import { describe, expect, test } from "bun:test";
import {
  COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1,
  RETRO_DEFAULT_SAMPLE_SIZE,
  RETRO_MAX_SAMPLE_SIZE,
  RETRO_PROPOSAL_DECISION_ACTIONS,
  buildRetroProposal,
  evaluateRetroProposalDecision,
  formatRetroProposalDetail,
  formatRetroProposalLine,
  formatRetroProposalLines,
  selectRetroDeliveries,
  validateRetroProposal,
  validateRetroProposalDecisionInput,
  validateRetroTriggerConfig,
  type RetroIntegratedDeliveryRecord,
  type RetroMetricReference,
  type RetroProposalView,
} from "@software-factory/core";

function delivery(
  overrides: Partial<RetroIntegratedDeliveryRecord> = {},
): RetroIntegratedDeliveryRecord {
  return {
    runId: "11111111-1111-4111-8111-111111111111",
    projectId: "project-a",
    task: "implement",
    ticketRef: "T-1",
    status: "succeeded",
    createdAt: "2026-01-01T10:00:00.000Z",
    integratedAt: "2026-01-01T11:00:00.000Z",
    acceptedAt: "2026-01-01T11:30:00.000Z",
    acceptanceState: "delivery-accepted",
    publication: {
      repository: "acme/app",
      branch: "factory/run/11111111",
      commitSha: "a".repeat(40),
      prNumber: 1,
      prUrl: "https://github.example/acme/app/pull/1",
    },
    usage: {
      attempts: 1,
      succeeded: 1,
      failed: 0,
      costUsd: 0.05,
      durationMs: 1000,
      tokens: 120,
      failureCauses: [],
    },
    proofs: [
      {
        kind: "delivery",
        validity: "current",
        evaluatedCommit: "a".repeat(40),
        evidence: [{ kind: "code-delivery", checksum: "b".repeat(64) }],
      },
    ],
    artifacts: [{ kind: "run-summary", checksum: "c".repeat(64) }],
    ...overrides,
  };
}

describe("retro trigger configuration and sample selection", () => {
  test("validates sample and period triggers and rejects malformed or sensitive input", () => {
    expect(validateRetroTriggerConfig({ kind: "sample" })).toEqual({
      ok: true,
      value: { kind: "sample", sampleSize: RETRO_DEFAULT_SAMPLE_SIZE },
    });
    expect(
      validateRetroTriggerConfig({ kind: "sample", sampleSize: 3 }),
    ).toEqual({ ok: true, value: { kind: "sample", sampleSize: 3 } });
    expect(
      validateRetroTriggerConfig({
        kind: "period",
        since: "2026-01-01T00:00:00.000Z",
        until: "2026-01-02T00:00:00.000Z",
      }),
    ).toEqual({
      ok: true,
      value: {
        kind: "period",
        since: "2026-01-01T00:00:00.000Z",
        until: "2026-01-02T00:00:00.000Z",
      },
    });

    expect(
      validateRetroTriggerConfig({ kind: "sample", sampleSize: 0 }).ok,
    ).toBe(false);
    expect(
      validateRetroTriggerConfig({
        kind: "sample",
        sampleSize: RETRO_MAX_SAMPLE_SIZE + 1,
      }).ok,
    ).toBe(false);
    expect(
      validateRetroTriggerConfig({ kind: "sample", prompt: "conversa" }).ok,
    ).toBe(false);
    expect(
      validateRetroTriggerConfig({ kind: "period", since: "invalid" }).ok,
    ).toBe(false);
    expect(
      validateRetroTriggerConfig({
        kind: "period",
        since: "2026-01-02T00:00:00.000Z",
        until: "2026-01-01T00:00:00.000Z",
      }).ok,
    ).toBe(false);
    expect(
      validateRetroTriggerConfig(
        { kind: "sample", sampleSize: 2 },
        ["retro-secret-55"],
      ).ok,
    ).toBe(true);
    expect(
      validateRetroTriggerConfig(
        { kind: "period", since: "retro-secret-55", until: "2026-01-01T00:00:00.000Z" },
        ["retro-secret-55"],
      ).ok,
    ).toBe(false);
  });

  test("selects the latest configured sample of integrated deliveries and period windows deterministically", () => {
    const deliveries = [
      delivery({
        runId: "run-1",
        integratedAt: "2026-01-01T11:00:00.000Z",
      }),
      delivery({
        runId: "run-2",
        integratedAt: "2026-01-03T11:00:00.000Z",
      }),
      delivery({
        runId: "run-3",
        integratedAt: "2026-01-02T11:00:00.000Z",
      }),
    ];
    const sample = selectRetroDeliveries({
      deliveries,
      trigger: { kind: "sample", sampleSize: 2 },
    });
    expect(sample.ok).toBe(true);
    if (!sample.ok) return;
    expect(sample.selected.map((entry) => entry.runId)).toEqual([
      "run-3",
      "run-2",
    ]);
    expect(sample.eligibleCount).toBe(3);

    const period = selectRetroDeliveries({
      deliveries: [...deliveries].reverse(),
      trigger: {
        kind: "period",
        since: "2026-01-01T12:00:00.000Z",
        until: "2026-01-03T12:00:00.000Z",
      },
    });
    expect(period.ok).toBe(true);
    if (!period.ok) return;
    expect(period.selected.map((entry) => entry.runId)).toEqual([
      "run-3",
      "run-2",
    ]);
    expect(period.eligibleCount).toBe(2);
  });

  test("builds a sanitized pending proposal with problem, evidence, hypothesis, expected metric, estimated cost, scope, origin and artifacts", () => {
    const knownSecret = "RETRO-SECRET-55-TOKEN";
    const metrics: RetroMetricReference[] = [
      {
        definitionId: "cost-per-accepted-delivery",
        version: 1,
        hash: COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.hash,
        scope: "project",
        values: {
          acceptedDeliveries: 2,
          runs: 2,
          runsWithoutAcceptedDelivery: 0,
          attempts: 3,
          totalCostUsd: 0.2,
          costPerAcceptedDeliveryUsd: 0.1,
        },
      },
    ];
    const input = {
      projectId: "project-a",
      trigger: { kind: "sample" as const, sampleSize: 2 },
      generatedAt: "2026-01-04T00:00:00.000Z",
      requestedBy: "operator-55",
      knownSecrets: [knownSecret],
      maintenance: {
        task: "retro" as const,
        maintenance: true,
        projectId: "project-a",
        allowed: true,
        reason: "allowed" as const,
        message: null,
        budget: {
          configured: true,
          projectId: "project-a",
          scope: "maintenance" as const,
          scopeId: "project-a",
          limitUsd: 1,
          reservedUsd: 0,
          remainingUsd: 1,
        },
        capacity: {
          configured: true,
          projectId: "project-a",
          maxConcurrentRuns: 1,
          activeRuns: 0,
          remainingRuns: 1,
        },
      },
      metrics,
      deliveries: [
        delivery({
          runId: "run-1",
          ticketRef: `T-1 ${knownSecret}`,
          usage: {
            attempts: 2,
            succeeded: 1,
            failed: 1,
            costUsd: 0.1,
            durationMs: 2000,
            tokens: 200,
            failureCauses: ["quota-exhausted"],
          },
          prompt: "PROMPT-SECRET-55",
          error: "ERROR-SECRET-55",
          reasoning: "private chain of thought",
        } as unknown as RetroIntegratedDeliveryRecord & Record<string, unknown>),
        delivery({
          runId: "run-2",
          ticketRef: "T-2",
          integratedAt: "2026-01-02T11:00:00.000Z",
          acceptedAt: "2026-01-02T11:30:00.000Z",
          usage: {
            attempts: 1,
            succeeded: 1,
            failed: 0,
            costUsd: 0.1,
            durationMs: 1000,
            tokens: 100,
            failureCauses: [],
          },
        }),
      ],
    };
    const result = buildRetroProposal(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const proposal = result.proposal;
    expect(proposal.contractVersion).toBe(1);
    expect(proposal.projectId).toBe("project-a");
    expect("status" in proposal).toBe(false);
    expect(proposal.requiresHumanDecision).toBe(true);
    expect(proposal.authorizesEffect).toBe(false);
    expect(proposal.trigger).toEqual({ kind: "sample", sampleSize: 2 });
    expect(proposal.problem).toContain("1 de 3");
    expect(proposal.hypothesis.length).toBeGreaterThan(10);
    expect(proposal.expectedMetric).toEqual({
      definitionId: "cost-per-accepted-delivery",
      definitionVersion: 1,
      definitionHash: COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.hash,
      metric: "costPerAcceptedDeliveryUsd",
      baseline: 0.1,
      target: 0.09,
      unit: "usd",
      description:
        "Reduzir custo por entrega aceita de $0.1 para $0.09 após a mudança sugerida",
    });
    expect(proposal.estimatedCostUsd).toBe(0.1);
    expect(proposal.suggestedScope).toEqual({
      summary:
        "Mudança delimitada na Task implement para reduzir retrabalho e custo",
      tasks: ["implement"],
      maxRuns: 1,
      estimatedDeliveries: 1,
    });
    expect(proposal.origin).toMatchObject({
      source: "task-retro",
      contractVersion: 1,
      projectId: "project-a",
      trigger: { kind: "sample", sampleSize: 2 },
      requestedBy: "operator-55",
      generatedAt: "2026-01-04T00:00:00.000Z",
      selectedRunIds: ["run-1", "run-2"],
      selectedPrs: [
        {
          runId: "run-1",
          repository: "acme/app",
          prNumber: 1,
          prUrl: "https://github.example/acme/app/pull/1",
        },
        {
          runId: "run-2",
          repository: "acme/app",
          prNumber: 1,
          prUrl: "https://github.example/acme/app/pull/1",
        },
      ],
      maintenance: {
        allowed: true,
        reason: "allowed",
        budget: { limitUsd: 1, remainingUsd: 1 },
        capacity: { maxConcurrentRuns: 1, activeRuns: 0 },
      },
    });
    expect(proposal.metrics).toEqual(metrics);
    expect(proposal.evidence.length).toBeGreaterThanOrEqual(4);
    expect(proposal.evidence.some((item) => item.kind === "integrated-delivery")).toBe(true);
    expect(proposal.evidence.some((item) => item.kind === "proof")).toBe(true);
    expect(proposal.evidence.some((item) => item.kind === "artifact")).toBe(true);
    expect(proposal.artifacts.map((item) => item.kind)).toEqual([
      "proposal",
      "evidence",
      "metrics",
    ]);
    expect(proposal.artifacts.every((item) => /^[0-9a-f]{64}$/.test(item.checksum))).toBe(true);
    expect(proposal.inputChecksum).toMatch(/^[0-9a-f]{64}$/);
    expect(proposal.inputChecksum).toBe(proposal.artifacts[0]!.checksum);

    const serialized = JSON.stringify(proposal);
    expect(serialized).not.toContain(knownSecret);
    expect(serialized).not.toContain("PROMPT-SECRET-55");
    expect(serialized).not.toContain("ERROR-SECRET-55");
    expect(serialized).not.toContain("private chain of thought");
    expect(validateRetroProposal(proposal, [knownSecret])).toEqual({
      ok: true,
    });

    const reordered = buildRetroProposal({
      ...input,
      deliveries: [...input.deliveries].reverse(),
    });
    expect(reordered.ok).toBe(true);
    if (reordered.ok) {
      expect(reordered.proposal.inputChecksum).toBe(proposal.inputChecksum);
      expect(reordered.proposal.evidence).toEqual(proposal.evidence);
    }

    const noSamples = buildRetroProposal({
      ...input,
      trigger: { kind: "period", since: "2030-01-01T00:00:00.000Z", until: "2030-01-02T00:00:00.000Z" },
    });
    expect(noSamples.ok).toBe(false);
    if (!noSamples.ok) {
      expect(noSamples.reason).toBe("no-samples");
    }
  });

  test("formats pending retro proposals for CLI and status output without leaking secrets", () => {
    const built = buildRetroProposal({
      projectId: "project-a",
      trigger: { kind: "sample", sampleSize: 1 },
      generatedAt: "2026-01-04T00:00:00.000Z",
      deliveries: [delivery()],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const record = {
      ...built.proposal,
      id: "77777777-7777-4777-8777-777777777777",
      status: "pending" as const,
      createdAt: "2026-01-04T00:00:01.000Z",
      updatedAt: "2026-01-04T00:00:01.000Z",
    };
    const line = formatRetroProposalLine(record);
    expect(line).toBe(
      "Retro proposta 77777777 · projeto=project-a · status=pending · custo estimado=$0.05 · métrica esperada=costPerAcceptedDeliveryUsd · decisão humana pendente",
    );
    expect(formatRetroProposalLines([record])).toEqual([line]);
    expect(formatRetroProposalLines([])).toEqual([]);
    const detail = formatRetroProposalDetail(record).join("\n");
    expect(detail).toContain("status: pending");
    expect(detail).toContain("problema:");
    expect(detail).toContain("hipótese:");
    expect(detail).toContain("métrica esperada: costPerAcceptedDeliveryUsd");
    expect(detail).toContain("custo estimado: $0.05");
    expect(detail).toContain("escopo sugerido:");
    expect(detail).toContain("origem:");
    expect(detail).toContain("evidências (");
    expect(detail).toContain("artefatos (");
    expect(detail).toContain("77777777");
    expect(detail).toContain("pr #1");
    expect(detail).toContain("acme/app");
    expect(detail).not.toContain("undefined");
    expect(
      formatRetroProposalLines([
        { projectId: "broken" } as never,
      ])[0],
    ).toContain("status=pending");

    const decidedDetail = formatRetroProposalDetail({
      ...record,
      status: "rejected",
      decision: {
        choice: "reject",
        status: "rejected",
        reason: "fora do escopo",
        materializedWork: false,
        triggerId: null,
        runId: null,
      },
    }).join("\n");
    expect(decidedDetail).toContain("status: rejected");
    expect(decidedDetail).toContain("decisão humana: reject");
    expect(decidedDetail).toContain("motivo: fora do escopo");
    expect(decidedDetail).toContain("materializado=não");
  });

  test("validates explicit human decision input and accepts, rejects or archives with reason", () => {
    expect(RETRO_PROPOSAL_DECISION_ACTIONS).toEqual([
      "accept",
      "reject",
      "archive",
    ]);
    expect(
      validateRetroProposalDecisionInput({
        proposalId: "proposal-1",
        decision: "accept",
        reason: "validated improvement",
      }),
    ).toEqual({
      ok: true,
      value: {
        proposalId: "proposal-1",
        decision: "accept",
        reason: "validated improvement",
      },
    });
    expect(
      validateRetroProposalDecisionInput({
        proposalId: "proposal-1",
        decision: "reject",
        reason: "fora do escopo atual",
      }).ok,
    ).toBe(true);
    expect(
      validateRetroProposalDecisionInput({
        proposalId: "proposal-1",
        decision: "archive",
        reason: "obsoleto",
      }).ok,
    ).toBe(true);
    expect(
      validateRetroProposalDecisionInput({
        proposalId: "proposal-1",
        decision: "delete",
        reason: "invalid action",
      }).ok,
    ).toBe(false);
    expect(
      validateRetroProposalDecisionInput({
        proposalId: "proposal-1",
        decision: "accept",
        reason: "",
      }).ok,
    ).toBe(false);
    expect(
      validateRetroProposalDecisionInput({
        proposalId: "",
        decision: "accept",
        reason: "missing id",
      }).ok,
    ).toBe(false);
    expect(
      validateRetroProposalDecisionInput({
        proposalId: "proposal-1",
        decision: "accept",
        reason: "use token retrofit-secret-56",
      }, ["retrofit-secret-56"]),
    ).toEqual({
      ok: true,
      value: {
        proposalId: "proposal-1",
        decision: "accept",
        reason: "use token [redacted]",
      },
    });
  });

  test("only explicit human acceptance materializes linked work and rejects non-pending or invalid proposals", () => {
    const built = buildRetroProposal({
      projectId: "project-a",
      trigger: { kind: "sample", sampleSize: 1 },
      generatedAt: "2026-01-04T00:00:00.000Z",
      deliveries: [
        delivery({
          runId: "run-1",
          ticketRef: "T-1 retro-secret-56",
          prompt: "PROMPT-SECRET-56",
          error: "ERROR-SECRET-56",
          reasoning: "private chain of thought",
        } as unknown as RetroIntegratedDeliveryRecord & Record<string, unknown>),
      ],
      knownSecrets: ["retro-secret-56"],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const pending: RetroProposalView = {
      ...built.proposal,
      id: "88888888-8888-4888-8888-888888888888",
      status: "pending",
      createdAt: "2026-01-04T00:00:01.000Z",
      updatedAt: "2026-01-04T00:00:01.000Z",
    };
    const actor = { id: "operator-56", surface: "api" };

    const accepted = evaluateRetroProposalDecision({
      proposal: pending,
      decision: "accept",
      reason: "aceito com retro-secret-56",
      actor,
      operationId: "operation-56",
      decidedAt: "2026-01-04T00:10:00.000Z",
      knownSecrets: ["retro-secret-56"],
      recommendation: {
        source: "model/decisions#v1",
        choice: "reject",
      },
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.decision).toMatchObject({
      proposalId: pending.id,
      choice: "accept",
      status: "accepted",
      reason: "aceito com [redacted]",
      actor,
      operationId: "operation-56",
      decidedAt: "2026-01-04T00:10:00.000Z",
      materializedWork: true,
      triggerId: null,
      runId: null,
    });
    expect(accepted.work).not.toBeNull();
    expect(accepted.work).toMatchObject({
      proposalId: pending.id,
      projectId: "project-a",
      task: "implement",
      ticketRef: `retro-proposal:${pending.id}`,
      labelOrCommand: "retro-proposal-accepted",
      decisionId: `retro-proposal:${pending.id}`,
    });
    expect(accepted.work!.prompt).toContain("Custo por entrega aceita");
    expect(accepted.work!.prompt).toContain("costPerAcceptedDeliveryUsd");
    expect(accepted.work!.prompt).not.toContain("retro-secret-56");
    expect(accepted.work!.prompt).not.toContain("PROMPT-SECRET-56");
    expect(accepted.work!.prompt).not.toContain("ERROR-SECRET-56");
    expect(accepted.work!.prompt).not.toContain("private chain of thought");

    for (const [decision, status] of [
      ["reject", "rejected"],
      ["archive", "archived"],
    ] as const) {
      const resolved = evaluateRetroProposalDecision({
        proposal: pending,
        decision,
        reason:
          decision === "reject" ? "fora do escopo" : "proposta obsoleta",
        actor,
        operationId: "operation-56",
        decidedAt: "2026-01-04T00:10:00.000Z",
      });
      expect(resolved.ok).toBe(true);
      if (!resolved.ok) return;
      expect(resolved.decision).toMatchObject({
        proposalId: pending.id,
        choice: decision,
        status,
        reason: decision === "reject" ? "fora do escopo" : "proposta obsoleta",
        materializedWork: false,
        triggerId: null,
        runId: null,
      });
      expect(resolved.work).toBeNull();
    }

    for (const status of ["accepted", "rejected", "archived"] as const) {
      const stale = evaluateRetroProposalDecision({
        proposal: { ...pending, status },
        decision: "accept",
        reason: "já decidida",
        actor,
      });
      expect(stale.ok).toBe(false);
      if (!stale.ok) expect(stale.reason).toBe("proposal-not-pending");
    }

    const tampered = evaluateRetroProposalDecision({
      proposal: { ...pending, authorizesEffect: true },
      decision: "accept",
      reason: "tentativa de conteúdo autorizador",
      actor,
    });
    expect(tampered.ok).toBe(false);
    if (!tampered.ok) expect(tampered.reason).toBe("invalid-proposal");

    const noHuman = evaluateRetroProposalDecision({
      proposal: { ...pending, requiresHumanDecision: false },
      decision: "accept",
      reason: "tentativa sem revisão humana",
      actor,
    });
    expect(noHuman.ok).toBe(false);
    if (!noHuman.ok) expect(noHuman.reason).toBe("invalid-proposal");

    const missingActor = evaluateRetroProposalDecision({
      proposal: pending,
      decision: "accept",
      reason: "sem ator",
      actor: { id: "", surface: "api" },
    });
    expect(missingActor.ok).toBe(false);
    if (!missingActor.ok) expect(missingActor.reason).toBe("invalid-actor");
  });

  test("never materializes maintenance tasks from Retro proposals and keeps child Run proof lineage", () => {
    const built = buildRetroProposal({
      projectId: "project-a",
      trigger: { kind: "sample", sampleSize: 1 },
      generatedAt: "2026-01-04T00:00:00.000Z",
      deliveries: [
        delivery({
          task: "ratchet",
          proofs: [
            {
              kind: "delivery",
              validity: "current",
              runId: "11111111-1111-4111-8111-111111111111",
              evaluatedCommit: "a".repeat(40),
              evidence: [{ kind: "code-delivery", checksum: "b".repeat(64) }],
            },
            {
              kind: "review",
              validity: "current",
              runId: "22222222-2222-4222-8222-222222222222",
              evaluatedCommit: "a".repeat(40),
              evidence: [{ kind: "diff", checksum: "c".repeat(64) }],
            },
          ],
        }),
      ],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.proposal.suggestedScope.tasks).toEqual(["implement"]);
    const reviewProof = built.proposal.evidence.find(
      (entry) =>
        entry.kind === "proof" &&
        entry.proofKind === "review" &&
        entry.runId === "22222222-2222-4222-8222-222222222222",
    );
    expect(reviewProof).toMatchObject({
      validity: "current",
      evaluatedCommit: "a".repeat(40),
      checksum: "c".repeat(64),
    });

    const tampered = {
      ...built.proposal,
      id: "66666666-6666-4666-8666-666666666666",
      status: "pending" as const,
      suggestedScope: {
        ...built.proposal.suggestedScope,
        tasks: ["ratchet" as const],
      },
    };
    const decision = evaluateRetroProposalDecision({
      proposal: tampered,
      decision: "accept",
      reason: "aceite",
      actor: { id: "alice", surface: "api" },
      operationId: "operation-56",
      decidedAt: "2026-01-04T00:10:00.000Z",
    });
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    expect(decision.work?.task).toBe("implement");
  });

  test("rejects proposals carrying secrets or private reasoning fields", () => {
    const built = buildRetroProposal({
      projectId: "project-a",
      trigger: { kind: "sample", sampleSize: 1 },
      generatedAt: "2026-01-04T00:00:00.000Z",
      deliveries: [delivery()],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const tampered = {
      ...built.proposal,
      evidence: [
        ...built.proposal.evidence,
        { kind: "integrated-delivery", prompt: "private" },
      ],
    };
    expect(validateRetroProposal(tampered).ok).toBe(false);
    const leaked = {
      ...built.proposal,
      hypothesis: "usar token ghp_abcdefghijklmnopqrstuvwxyz012345",
    };
    expect(validateRetroProposal(leaked).ok).toBe(false);
  });
});
