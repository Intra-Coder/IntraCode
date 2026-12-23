import { describe, expect, test } from "bun:test";
import {
  COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1,
  COST_PER_ACCEPTED_DELIVERY_DEFINITION_ID,
  COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1,
  COST_PER_ACCEPTED_DELIVERY_DEFINITION_VERSION,
  buildCostPerAcceptedDeliveryMetricDefinition,
  computeCostPerAcceptedDeliveryMetrics,
  costPerAcceptedDeliveryInputChecksum,
  formatCostPerAcceptedDeliveryMetricLine,
  formatCostPerAcceptedDeliveryMetricsLines,
  isMetricDefinitionId,
  parseMetricDefinitionRegistration,
  planCostPerAcceptedDeliveryDefinitionVersion,
  validateCostPerAcceptedDeliveryDefinitionContent,
  type CostPerAcceptedDeliveryInput,
  type CostPerAcceptedDeliveryMetricDefinitionContent,
} from "../index";

const fixedNow = "2026-01-02T00:00:00.000Z";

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
    {
      runId: "run-accepted-b2",
      projectId: "proj-b",
      missionId: null,
      task: "implement",
      ticketRef: "T-5",
      status: "succeeded",
      createdAt: "2026-01-01T15:00:00.000Z",
      acceptanceState: "delivery-accepted",
    },
  ],
  usage: [
    // Fallback: the failed attempt and the following successful attempt both
    // belong to the accepted Run's real recorded cost.
    {
      runId: "run-accepted-fallback",
      attempt: 1,
      costUsd: 0.03,
    },
    {
      runId: "run-accepted-fallback",
      attempt: 2,
      costUsd: 0.07,
    },
    { runId: "run-accepted", attempt: 1, costUsd: 0.05 },
    { runId: "run-rejected", attempt: 1, costUsd: 0.04 },
    { runId: "run-partial", attempt: 1, costUsd: 0.02 },
    { runId: "run-accepted-b", attempt: 1, costUsd: 0.06 },
    { runId: "run-accepted-b2", attempt: 1, costUsd: 0.01 },
  ],
};

describe("versioned cost per accepted delivery metric", () => {
  test("exposes a versioned deterministic definition for cost per accepted delivery", () => {
    expect(COST_PER_ACCEPTED_DELIVERY_DEFINITION_ID).toBe(
      "cost-per-accepted-delivery",
    );
    expect(COST_PER_ACCEPTED_DELIVERY_DEFINITION_VERSION).toBe(1);
    expect(COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.id).toBe(
      "cost-per-accepted-delivery",
    );
    expect(COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.version).toBe(1);
    expect(COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.hash).toMatch(
      /^[a-f0-9]{64}$/,
    );
    expect(COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.formula.length).toBeGreaterThan(
      0,
    );
    expect(COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.parameters).toEqual({
      acceptedStates: ["delivery-accepted", "delivery-published"],
      costBasis: "recorded-attempt-usage",
      costScope: "all-runs-in-scope",
      missingCost: "zero",
      usdRoundingDigits: 6,
    });
    expect(COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.aggregation).toEqual({
      scopes: ["run", "project", "mission"],
      unit: "run",
      ordering: "timestamp-asc-then-id-asc",
      zeroDenominator: "null",
      runsWithoutAcceptedDelivery:
        "cost-included-in-numerator-excluded-from-denominator",
    });
  });

  test("sums recorded real cost including Fallback attempts and excludes rejected and partial deliveries from the denominator", () => {
    const result = computeCostPerAcceptedDeliveryMetrics(fixture, {
      now: fixedNow,
    });
    expect(result.generatedAt).toBe(fixedNow);
    expect(result.scope).toEqual({ kind: "global", id: null });
    expect(result.definition.id).toBe("cost-per-accepted-delivery");
    expect(result.definition.version).toBe(1);
    expect(result.definition.hash).toBe(
      COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.hash,
    );
    expect(result.inputChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(result.summary).toEqual({
      acceptedDeliveries: 4,
      runs: 6,
      runsWithoutAcceptedDelivery: 2,
      attempts: 7,
      totalCostUsd: 0.28,
      costPerAcceptedDeliveryUsd: 0.07,
    });
    expect(result.byProject).toEqual([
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
        acceptedDeliveries: 2,
        runs: 2,
        runsWithoutAcceptedDelivery: 0,
        attempts: 2,
        totalCostUsd: 0.07,
        costPerAcceptedDeliveryUsd: 0.035,
      },
    ]);
    expect(result.byMission).toEqual([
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
    expect(result.byRun.map((run) => run.runId)).toEqual([
      "run-accepted-fallback",
      "run-accepted",
      "run-rejected",
      "run-partial",
      "run-accepted-b",
      "run-accepted-b2",
    ]);
    expect(result.byRun[0]).toMatchObject({
      runId: "run-accepted-fallback",
      projectId: "proj-a",
      missionId: "mission-1",
      accepted: true,
      acceptanceState: "delivery-accepted",
      acceptedDeliveries: 1,
      runs: 1,
      runsWithoutAcceptedDelivery: 0,
      attempts: 2,
      totalCostUsd: 0.1,
      costPerAcceptedDeliveryUsd: 0.1,
    });
    expect(result.byRun[2]).toMatchObject({
      runId: "run-rejected",
      accepted: false,
      acceptanceState: "run-closed",
      acceptedDeliveries: 0,
      runs: 1,
      runsWithoutAcceptedDelivery: 1,
      attempts: 1,
      totalCostUsd: 0.04,
      costPerAcceptedDeliveryUsd: null,
    });
    expect(result.byRun[3]).toMatchObject({
      runId: "run-partial",
      accepted: false,
      acceptanceState: "delivery-integrated",
      acceptedDeliveries: 0,
      runs: 1,
      runsWithoutAcceptedDelivery: 1,
      attempts: 1,
      totalCostUsd: 0.02,
      costPerAcceptedDeliveryUsd: null,
    });
  });

  test("returns null cost per accepted delivery when no delivery was accepted while keeping recorded cost", () => {
    const result = computeCostPerAcceptedDeliveryMetrics(
      {
        runs: fixture.runs.filter(
          (run) =>
            run.runId === "run-rejected" || run.runId === "run-partial",
        ),
        usage: fixture.usage!.filter(
          (entry) =>
            entry.runId === "run-rejected" || entry.runId === "run-partial",
        ),
      },
      { now: fixedNow },
    );
    expect(result.summary).toEqual({
      acceptedDeliveries: 0,
      runs: 2,
      runsWithoutAcceptedDelivery: 2,
      attempts: 2,
      totalCostUsd: 0.06,
      costPerAcceptedDeliveryUsd: null,
    });
    expect(result.byRun.every((run) => run.costPerAcceptedDeliveryUsd === null)).toBe(
      true,
    );
  });

  test("uses recorded attempt costs deterministically, treating missing cost as zero and ignoring malformed or duplicate attempts", () => {
    const input: CostPerAcceptedDeliveryInput = {
      runs: [
        {
          runId: "run-accepted",
          projectId: "proj-a",
          missionId: "mission-1",
          status: "succeeded",
          createdAt: "2026-01-01T10:00:00.000Z",
          acceptanceState: "delivery-accepted",
        },
        {
          runId: "run-no-usage",
          projectId: "proj-a",
          missionId: "mission-1",
          status: "succeeded",
          createdAt: "2026-01-01T11:00:00.000Z",
          acceptanceState: "delivery-accepted",
        },
      ],
      usage: [
        { runId: "run-accepted", attempt: 1, costUsd: 0.03 },
        { runId: "run-accepted", attempt: 1, costUsd: 0.03 },
        { runId: "run-accepted", attempt: 2, costUsd: 0.07 },
        // Ignored: unknown run, invalid attempt, negative/non-finite cost.
        { runId: "unknown-run", attempt: 1, costUsd: 9 },
        { runId: "run-accepted", attempt: 0, costUsd: 9 },
        { runId: "run-accepted", attempt: 3, costUsd: -1 },
        { runId: "run-accepted", attempt: 4, costUsd: Number.NaN },
      ],
    };
    const forward = computeCostPerAcceptedDeliveryMetrics(input, {
      now: fixedNow,
    });
    const reversed = computeCostPerAcceptedDeliveryMetrics(
      {
        runs: [...input.runs].reverse(),
        usage: [...input.usage!].reverse(),
      },
      { now: fixedNow },
    );
    expect(forward.summary).toEqual({
      acceptedDeliveries: 2,
      runs: 2,
      runsWithoutAcceptedDelivery: 0,
      attempts: 2,
      totalCostUsd: 0.1,
      costPerAcceptedDeliveryUsd: 0.05,
    });
    expect(forward.inputChecksum).toBe(reversed.inputChecksum);
    expect(forward.summary).toEqual(reversed.summary);
    expect(forward.byProject).toEqual(reversed.byProject);
    expect(forward.byMission).toEqual(reversed.byMission);
    expect(forward.inputChecksum).toBe(
      costPerAcceptedDeliveryInputChecksum(input),
    );
  });

  test("validates definition content and plans immutable definition versions", () => {
    const valid = validateCostPerAcceptedDeliveryDefinitionContent(
      COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1,
    );
    expect(valid.ok).toBe(true);
    expect(
      buildCostPerAcceptedDeliveryMetricDefinition(
        COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1,
        1,
      ).hash,
    ).toBe(COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.hash);
    expect(
      validateCostPerAcceptedDeliveryDefinitionContent({
        ...COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1,
        parameters: {
          ...COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1.parameters,
          acceptedStates: ["delivery-accepted", "unknown-state"],
        },
      }).ok,
    ).toBe(false);
    expect(
      validateCostPerAcceptedDeliveryDefinitionContent({
        ...COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1,
        parameters: {
          ...COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1.parameters,
          acceptedStates: ["delivery-accepted", "delivery-accepted"],
        },
      }).ok,
    ).toBe(false);
    expect(
      validateCostPerAcceptedDeliveryDefinitionContent({
        ...COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1,
        parameters: {
          ...COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1.parameters,
          costBasis: "estimated",
        },
      }).ok,
    ).toBe(false);
    expect(
      validateCostPerAcceptedDeliveryDefinitionContent({
        ...COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1,
        formula: "token sk-abcdefghijklmnopqrstuvwxyz123456",
      }).ok,
    ).toBe(false);
    expect(
      validateCostPerAcceptedDeliveryDefinitionContent({
        ...COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1,
        unexpected: true,
      }).ok,
    ).toBe(false);

    const v2Content: CostPerAcceptedDeliveryMetricDefinitionContent = {
      ...COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1,
      description: "Nova definição somente com entregas publicadas.",
      parameters: {
        ...COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1.parameters,
        acceptedStates: ["delivery-published"],
        usdRoundingDigits: 4,
      },
    };
    expect(
      buildCostPerAcceptedDeliveryMetricDefinition(v2Content, 2).hash,
    ).not.toBe(COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.hash);
    const created = planCostPerAcceptedDeliveryDefinitionVersion({
      content: COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1,
      existing: [COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1],
    });
    expect(created).toMatchObject({ ok: true, action: "existing" });
    const next = planCostPerAcceptedDeliveryDefinitionVersion({
      content: v2Content,
      existing: [COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1],
    });
    expect(next).toMatchObject({
      ok: true,
      action: "created",
      definition: { id: "cost-per-accepted-delivery", version: 2 },
    });
    const conflict = planCostPerAcceptedDeliveryDefinitionVersion({
      content: v2Content,
      existing: [COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1],
      requestedVersion: 1,
    });
    expect(conflict).toMatchObject({
      ok: false,
      reason: "version-conflict",
    });
    const invalidVersion = planCostPerAcceptedDeliveryDefinitionVersion({
      content: v2Content,
      existing: [COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1],
      requestedVersion: 0,
    });
    expect(invalidVersion).toMatchObject({
      ok: false,
      reason: "invalid-version",
    });
  });

  test("deduplicates divergent duplicate Runs deterministically independent of input order", () => {
    const accepted = {
      runId: "run-dup",
      projectId: "proj-a",
      missionId: null,
      task: "implement",
      ticketRef: "T-DUP",
      status: "succeeded",
      createdAt: "2026-01-01T10:00:00.000Z",
      acceptanceState: "delivery-accepted",
    };
    const closed = {
      ...accepted,
      createdAt: "2026-01-01T11:00:00.000Z",
      acceptanceState: "run-closed",
    };
    const usage = [{ runId: "run-dup", attempt: 1, costUsd: 0.1 }];
    const forward = computeCostPerAcceptedDeliveryMetrics(
      { runs: [accepted, closed], usage },
      { now: fixedNow },
    );
    const reverse = computeCostPerAcceptedDeliveryMetrics(
      { runs: [closed, accepted], usage },
      { now: fixedNow },
    );
    expect(reverse).toEqual(forward);
    expect(reverse.inputChecksum).toBe(forward.inputChecksum);
    expect(forward.summary.acceptedDeliveries).toBe(1);
    expect(forward.byRun).toHaveLength(1);
    expect(forward.byRun[0]?.acceptanceState).toBe("delivery-accepted");
  });

  test("keeps the documented v1-only HTTP registry limitation explicit", () => {
    // ADR 0045 Limits: HTTP definition registration and snapshots for
    // cost-per-accepted-delivery remain out of scope; the generic metric
    // registry only accepts delivery-flow and reliability.
    expect(isMetricDefinitionId(COST_PER_ACCEPTED_DELIVERY_DEFINITION_ID)).toBe(
      false,
    );
    const registration = parseMetricDefinitionRegistration({
      ...COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1,
      parameters: {
        ...COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1.parameters,
        acceptedStates: ["delivery-published"],
      },
    });
    expect(registration.ok).toBe(false);
    if (!registration.ok) {
      expect(registration.reasons).toContain("invalid-definition");
    }
  });

  test("formats cost per accepted delivery for CLI and status with version and hash", () => {
    const result = computeCostPerAcceptedDeliveryMetrics(fixture, {
      now: fixedNow,
    });
    const line = formatCostPerAcceptedDeliveryMetricLine(result);
    expect(line).toContain("Custo por entrega aceita (cost-per-accepted-delivery v1):");
    expect(line).toContain("total=$0.28");
    expect(line).toContain("entregas aceitas=4");
    expect(line).toContain("custo por entrega aceita=$0.07");
    expect(line).toContain("runs sem entrega aceita=2");

    const lines = formatCostPerAcceptedDeliveryMetricsLines(result);
    expect(lines[0]).toContain("cost-per-accepted-delivery v1");
    expect(lines[0]).toContain(result.definition.hash.slice(0, 12));
    expect(lines.join("\n")).toContain("Custo por entrega aceita: $0.07");
    expect(lines.join("\n")).toContain("projeto proj-a: total=$0.21");
    expect(lines.join("\n")).toContain(
      "missão mission-1 (proj-a): total=$0.19",
    );
    expect(lines.join("\n")).toContain(
      "run run-accepted-fallback [succeeded · aceita]",
    );

    const empty = computeCostPerAcceptedDeliveryMetrics(
      { runs: [fixture.runs[2]!], usage: [{ runId: "run-rejected", attempt: 1, costUsd: 0.04 }] },
      { now: fixedNow },
    );
    expect(formatCostPerAcceptedDeliveryMetricLine(empty)).toContain(
      "custo por entrega aceita=$—",
    );
    expect(formatCostPerAcceptedDeliveryMetricsLines(empty).join("\n")).toContain(
      "Custo por entrega aceita: $—",
    );
  });
});
