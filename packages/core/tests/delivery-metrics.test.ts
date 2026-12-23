import { describe, expect, test } from "bun:test";
import {
  DELIVERY_FLOW_DEFINITION_CONTENT_V1,
  DELIVERY_FLOW_DEFINITION_ID,
  DELIVERY_FLOW_DEFINITION_V1,
  DELIVERY_FLOW_DEFINITION_VERSION,
  buildDeliveryFlowMetricDefinition,
  computeDeliveryFlowMetrics,
  deliveryFlowInputChecksum,
  formatDeliveryFlowMetricLine,
  formatDeliveryFlowMetricsLines,
  formatDurationMs,
  formatMetricRatio,
  planDeliveryFlowMetricDefinitionVersion,
  validateDeliveryFlowMetricDefinitionContent,
  type DeliveryFlowInput,
  type DeliveryFlowMetricDefinitionContent,
} from "../index";

const fixedNow = "2026-01-02T00:00:00.000Z";

const fixture: DeliveryFlowInput = {
  runs: [
    {
      runId: "run-1",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "implement",
      ticketRef: "T-1",
      status: "succeeded",
      createdAt: "2026-01-01T10:00:00.000Z",
      startedAt: "2026-01-01T10:01:00.000Z",
      finishedAt: "2026-01-01T10:11:00.000Z",
      attempts: 2,
      acceptanceState: "delivery-accepted",
      acceptedAt: "2026-01-01T10:21:00.000Z",
      integratedAt: "2026-01-01T11:11:00.000Z",
      reviews: [
        {
          reviewId: "rev-1b",
          reviewedRunId: "run-1",
          verdict: "approved",
          at: "2026-01-01T10:20:00.000Z",
        },
        {
          reviewId: "rev-1a",
          reviewedRunId: "run-1",
          verdict: "findings",
          at: "2026-01-01T10:16:00.000Z",
        },
      ],
    },
    {
      runId: "run-2",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "rework",
      ticketRef: "T-1",
      status: "succeeded",
      createdAt: "2026-01-01T12:00:00.000Z",
      startedAt: "2026-01-01T12:01:00.000Z",
      finishedAt: "2026-01-01T12:10:00.000Z",
      attempts: 1,
      previousRunId: "run-1",
      acceptanceState: "delivery-accepted",
      acceptedAt: "2026-01-01T12:20:00.000Z",
      integratedAt: "2026-01-01T12:40:00.000Z",
    },
    {
      runId: "run-3",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "implement",
      ticketRef: "T-2",
      status: "succeeded",
      createdAt: "2026-01-01T13:00:00.000Z",
      finishedAt: "2026-01-01T13:10:00.000Z",
      attempts: 3,
      acceptanceState: "delivery-persisted",
    },
    {
      runId: "run-4",
      projectId: "proj-a",
      missionId: null,
      task: "explore",
      ticketRef: "T-3",
      status: "failed",
      createdAt: "2026-01-01T14:00:00.000Z",
      finishedAt: "2026-01-01T14:05:00.000Z",
      attempts: 1,
      acceptanceState: "run-closed",
    },
    {
      runId: "run-5",
      projectId: "proj-b",
      missionId: "mission-2",
      task: "rework",
      ticketRef: "T-4",
      status: "succeeded",
      createdAt: "2026-01-01T15:00:00.000Z",
      finishedAt: "2026-01-01T15:05:00.000Z",
      attempts: 1,
      acceptanceState: "delivery-accepted",
      acceptedAt: "2026-01-01T15:10:00.000Z",
    },
  ],
  reviews: [
    {
      reviewId: "rev-2a",
      reviewedRunId: "run-2",
      verdict: "approved",
      at: "2026-01-01T12:15:00.000Z",
    },
    {
      reviewId: "rev-2b",
      reviewedRunId: "run-2",
      verdict: "findings",
      at: "2026-01-01T12:18:00.000Z",
    },
    {
      reviewId: "rev-5a",
      reviewedRunId: "run-5",
      verdict: "approved",
      at: "2026-01-01T15:07:00.000Z",
    },
  ],
};

describe("versioned delivery and flow metrics", () => {
  test("exposes a versioned deterministic definition for the five PRD flow metrics", () => {
    expect(DELIVERY_FLOW_DEFINITION_ID).toBe("delivery-flow");
    expect(DELIVERY_FLOW_DEFINITION_VERSION).toBe(1);
    expect(DELIVERY_FLOW_DEFINITION_V1.version).toBe(1);
    expect(DELIVERY_FLOW_DEFINITION_V1.id).toBe("delivery-flow");
    expect(DELIVERY_FLOW_DEFINITION_V1.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(DELIVERY_FLOW_DEFINITION_V1.formulas).sort()).toEqual([
      "acceptedDeliveries",
      "firstReviewApproval",
      "runsPerAcceptedDelivery",
      "timeInReviewAndIntegration",
      "timeToIntegration",
    ]);
    expect(DELIVERY_FLOW_DEFINITION_V1.parameters).toMatchObject({
      acceptedStates: ["delivery-accepted", "delivery-published"],
      durationAggregate: "mean",
      durationRoundingDigits: 0,
      ratioRoundingDigits: 4,
    });
    expect(DELIVERY_FLOW_DEFINITION_V1.aggregation.scopes).toEqual([
      "run",
      "project",
      "mission",
    ]);
  });

  test("computes deterministic flow values from attempts, acceptance states and reviews", () => {
    const result = computeDeliveryFlowMetrics(fixture, { now: fixedNow });
    expect(result.generatedAt).toBe(fixedNow);
    expect(result.scope).toEqual({ kind: "global", id: null });
    expect(result.definition.id).toBe("delivery-flow");
    expect(result.definition.version).toBe(1);
    expect(result.definition.hash).toBe(DELIVERY_FLOW_DEFINITION_V1.hash);
    expect(result.inputChecksum).toMatch(/^[a-f0-9]{64}$/);

    expect(result.summary).toEqual({
      acceptedDeliveries: 3,
      runs: 5,
      attempts: 8,
      timeToIntegrationMs: 3_330_000,
      timeToIntegrationSamples: 2,
      firstReviewApprovalRate: 0.6667,
      firstReviewApproved: 2,
      firstReviewReviewed: 3,
      runsPerAcceptedDelivery: 1.6667,
      timeInReviewAndIntegrationMs: 1_900_000,
      timeInReviewAndIntegrationSamples: 3,
    });

    expect(result.byProject).toEqual([
      {
        projectId: "proj-a",
        acceptedDeliveries: 2,
        runs: 4,
        attempts: 7,
        timeToIntegrationMs: 3_330_000,
        timeToIntegrationSamples: 2,
        firstReviewApprovalRate: 0.5,
        firstReviewApproved: 1,
        firstReviewReviewed: 2,
        runsPerAcceptedDelivery: 2,
        timeInReviewAndIntegrationMs: 2_700_000,
        timeInReviewAndIntegrationSamples: 2,
      },
      {
        projectId: "proj-b",
        acceptedDeliveries: 1,
        runs: 1,
        attempts: 1,
        timeToIntegrationMs: null,
        timeToIntegrationSamples: 0,
        firstReviewApprovalRate: 1,
        firstReviewApproved: 1,
        firstReviewReviewed: 1,
        runsPerAcceptedDelivery: 1,
        timeInReviewAndIntegrationMs: 300_000,
        timeInReviewAndIntegrationSamples: 1,
      },
    ]);

    expect(result.byMission).toEqual([
      {
        missionId: "mission-1",
        projectId: "proj-a",
        acceptedDeliveries: 2,
        runs: 3,
        attempts: 6,
        timeToIntegrationMs: 3_330_000,
        timeToIntegrationSamples: 2,
        firstReviewApprovalRate: 0.5,
        firstReviewApproved: 1,
        firstReviewReviewed: 2,
        runsPerAcceptedDelivery: 1.5,
        timeInReviewAndIntegrationMs: 2_700_000,
        timeInReviewAndIntegrationSamples: 2,
      },
      {
        missionId: "mission-2",
        projectId: "proj-b",
        acceptedDeliveries: 1,
        runs: 1,
        attempts: 1,
        timeToIntegrationMs: null,
        timeToIntegrationSamples: 0,
        firstReviewApprovalRate: 1,
        firstReviewApproved: 1,
        firstReviewReviewed: 1,
        runsPerAcceptedDelivery: 1,
        timeInReviewAndIntegrationMs: 300_000,
        timeInReviewAndIntegrationSamples: 1,
      },
    ]);

    expect(result.byRun.map((run) => run.runId)).toEqual([
      "run-1",
      "run-2",
      "run-3",
      "run-4",
      "run-5",
    ]);
    expect(result.byRun[0]).toEqual({
      runId: "run-1",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "implement",
      ticketRef: "T-1",
      status: "succeeded",
      createdAt: "2026-01-01T10:00:00.000Z",
      accepted: true,
      acceptanceState: "delivery-accepted",
      acceptedDeliveries: 1,
      runs: 1,
      attempts: 2,
      timeToIntegrationMs: 4_260_000,
      timeToIntegrationSamples: 1,
      firstReviewApprovalRate: 0,
      firstReviewApproved: 0,
      firstReviewReviewed: 1,
      runsPerAcceptedDelivery: 1,
      timeInReviewAndIntegrationMs: 3_600_000,
      timeInReviewAndIntegrationSamples: 1,
    });
    const run3 = result.byRun.find((run) => run.runId === "run-3")!;
    expect(run3).toMatchObject({
      accepted: false,
      acceptedDeliveries: 0,
      timeToIntegrationMs: null,
      timeToIntegrationSamples: 0,
      firstReviewApprovalRate: null,
      firstReviewApproved: 0,
      firstReviewReviewed: 0,
      runsPerAcceptedDelivery: null,
      timeInReviewAndIntegrationMs: null,
      timeInReviewAndIntegrationSamples: 0,
    });
  });

  test("input order does not change the calculated result or checksum", () => {
    const reordered: DeliveryFlowInput = {
      runs: [...fixture.runs].reverse(),
      reviews: [...(fixture.reviews ?? [])].reverse(),
    };
    expect(deliveryFlowInputChecksum(reordered)).toBe(
      deliveryFlowInputChecksum(fixture),
    );
    expect(
      computeDeliveryFlowMetrics(reordered, { now: fixedNow }),
    ).toEqual(computeDeliveryFlowMetrics(fixture, { now: fixedNow }));
  });

  test("handles empty history with explicit null ratios and durations", () => {
    const result = computeDeliveryFlowMetrics({ runs: [] }, { now: fixedNow });
    expect(result.summary).toEqual({
      acceptedDeliveries: 0,
      runs: 0,
      attempts: 0,
      timeToIntegrationMs: null,
      timeToIntegrationSamples: 0,
      firstReviewApprovalRate: null,
      firstReviewApproved: 0,
      firstReviewReviewed: 0,
      runsPerAcceptedDelivery: null,
      timeInReviewAndIntegrationMs: null,
      timeInReviewAndIntegrationSamples: 0,
    });
    expect(result.byRun).toEqual([]);
    expect(result.byProject).toEqual([]);
    expect(result.byMission).toEqual([]);
  });

  test("validates definition content and rejects malformed versions", () => {
    expect(
      validateDeliveryFlowMetricDefinitionContent(
        DELIVERY_FLOW_DEFINITION_CONTENT_V1,
      ),
    ).toMatchObject({ ok: true });
    expect(
      validateDeliveryFlowMetricDefinitionContent({
        ...DELIVERY_FLOW_DEFINITION_CONTENT_V1,
        parameters: {
          ...DELIVERY_FLOW_DEFINITION_CONTENT_V1.parameters,
          acceptedStates: [],
        },
      }),
    ).toMatchObject({ ok: false });
    expect(
      validateDeliveryFlowMetricDefinitionContent({
        ...DELIVERY_FLOW_DEFINITION_CONTENT_V1,
        parameters: {
          ...DELIVERY_FLOW_DEFINITION_CONTENT_V1.parameters,
          durationAggregate: "sum",
        },
      }),
    ).toMatchObject({ ok: false });
    expect(
      validateDeliveryFlowMetricDefinitionContent({
        ...DELIVERY_FLOW_DEFINITION_CONTENT_V1,
        unexpected: true,
      }),
    ).toMatchObject({ ok: false });
  });

  test("changes in definition content create a new version without altering older versions", () => {
    const v1Content = DELIVERY_FLOW_DEFINITION_CONTENT_V1;
    const v2Content: DeliveryFlowMetricDefinitionContent = {
      ...v1Content,
      title: "Métricas versionadas de entrega e fluxo (v2)",
      parameters: {
        ...v1Content.parameters,
        durationAggregate: "median",
        ratioRoundingDigits: 2,
      },
    };
    const plannedFirst = planDeliveryFlowMetricDefinitionVersion({
      content: v1Content,
      existing: [],
    });
    expect(plannedFirst.ok).toBe(true);
    if (plannedFirst.ok) {
      expect(plannedFirst.action).toBe("created");
      expect(plannedFirst.definition.version).toBe(1);
      expect(plannedFirst.definition.hash).toBe(
        DELIVERY_FLOW_DEFINITION_V1.hash,
      );
    }

    const existing = [DELIVERY_FLOW_DEFINITION_V1];
    const repeated = planDeliveryFlowMetricDefinitionVersion({
      content: v1Content,
      existing,
    });
    expect(repeated).toMatchObject({
      ok: true,
      action: "existing",
      definition: { version: 1, hash: DELIVERY_FLOW_DEFINITION_V1.hash },
    });
    const changed = planDeliveryFlowMetricDefinitionVersion({
      content: v2Content,
      existing,
    });
    expect(changed.ok).toBe(true);
    if (changed.ok) {
      expect(changed.action).toBe("created");
      expect(changed.definition.version).toBe(2);
      expect(changed.definition.hash).not.toBe(
        DELIVERY_FLOW_DEFINITION_V1.hash,
      );
      expect(changed.definition.parameters.durationAggregate).toBe("median");
    }
    const conflict = planDeliveryFlowMetricDefinitionVersion({
      content: v2Content,
      existing,
      requestedVersion: 1,
    });
    expect(conflict).toMatchObject({ ok: false, reason: "version-conflict" });
    const skipped = planDeliveryFlowMetricDefinitionVersion({
      content: v2Content,
      existing,
      requestedVersion: 3,
    });
    expect(skipped).toMatchObject({ ok: false, reason: "version-conflict" });
    const invalid = planDeliveryFlowMetricDefinitionVersion({
      content: v2Content,
      existing,
      requestedVersion: 0,
    });
    expect(invalid).toMatchObject({ ok: false, reason: "invalid-version" });

    const v2Definition = buildDeliveryFlowMetricDefinition(v2Content, 2);
    const v1Result = computeDeliveryFlowMetrics(fixture, { now: fixedNow });
    const v2Result = computeDeliveryFlowMetrics(fixture, {
      now: fixedNow,
      definition: v2Definition,
    });
    expect(v2Result.definition.version).toBe(2);
    expect(v2Result.definition.hash).toBe(v2Definition.hash);
    expect(v2Result.summary.timeInReviewAndIntegrationMs).toBe(1_800_000);
    expect(v2Result.summary.runsPerAcceptedDelivery).toBe(1.67);
    expect(v2Result.summary.firstReviewApprovalRate).toBe(0.67);
    expect(v2Result.inputChecksum).toBe(v1Result.inputChecksum);
    // Recomputing with the default definition still yields the v1 values.
    expect(computeDeliveryFlowMetrics(fixture, { now: fixedNow })).toEqual(
      v1Result,
    );
    expect(v1Result.summary.timeInReviewAndIntegrationMs).toBe(1_900_000);
  });

  test("deduplicates divergent duplicate Runs deterministically independent of input order", () => {
    const base = {
      projectId: "proj-a",
      missionId: null,
      task: "implement",
      ticketRef: "T-DUP",
      status: "succeeded",
      createdAt: "2026-01-01T10:00:00.000Z",
      finishedAt: "2026-01-01T10:10:00.000Z",
      attempts: 1,
      acceptanceState: "delivery-accepted",
      acceptedAt: "2026-01-01T10:20:00.000Z",
    };
    const duplicate = {
      ...base,
      createdAt: "2026-01-01T11:00:00.000Z",
      acceptanceState: "run-closed",
      acceptedAt: null,
    };
    const forward = computeDeliveryFlowMetrics(
      { runs: [{ runId: "run-dup", ...base }, { runId: "run-dup", ...duplicate }] },
      { now: fixedNow },
    );
    const reverse = computeDeliveryFlowMetrics(
      { runs: [{ runId: "run-dup", ...duplicate }, { runId: "run-dup", ...base }] },
      { now: fixedNow },
    );
    expect(reverse).toEqual(forward);
    expect(reverse.inputChecksum).toBe(forward.inputChecksum);
    expect(forward.summary.acceptedDeliveries).toBe(1);
    expect(forward.byRun).toHaveLength(1);
    expect(forward.byRun[0]?.createdAt).toBe(base.createdAt);
  });

  test("formats versioned flow metrics consistently for CLI and dashboard", () => {
    expect(formatDurationMs(null)).toBe("—");
    expect(formatDurationMs(0)).toBe("0ms");
    expect(formatDurationMs(1500)).toBe("1.5s");
    expect(formatDurationMs(3_330_000)).toBe("55m 30s");
    expect(formatDurationMs(3_600_000)).toBe("1h 0m");
    expect(formatMetricRatio(0.6667)).toBe("66.7%");
    expect(formatMetricRatio(1)).toBe("100%");
    expect(formatMetricRatio(0)).toBe("0%");
    expect(formatMetricRatio(null)).toBe("—");

    const result = computeDeliveryFlowMetrics(fixture, { now: fixedNow });
    expect(formatDeliveryFlowMetricLine(result)).toBe(
      "Métricas de entrega e fluxo (delivery-flow v1): entregas aceitas=3 · tempo até integração=55m 30s · aprovação 1ª revisão=66.7% · runs por entrega=1.67 · tempo em revisão e integração=31m 40s",
    );
    const lines = formatDeliveryFlowMetricsLines(result);
    expect(lines[0]).toBe(
      `Métricas de entrega e fluxo — delivery-flow v1 · hash ${result.definition.hash.slice(0, 12)} · escopo global`,
    );
    expect(lines.join("\n")).toContain(
      "Entregas aceitas: 3 · Runs: 5 · tentativas: 8",
    );
    expect(lines.join("\n")).toContain(
      "Tempo até integração: 55m 30s (2 amostras)",
    );
    expect(lines.join("\n")).toContain(
      "Aprovação na primeira revisão: 66.7% (2/3)",
    );
    expect(lines.join("\n")).toContain("Runs por entrega aceita: 1.67");
    expect(lines.join("\n")).toContain(
      "Tempo em revisão e integração: 31m 40s (3 amostras)",
    );
    expect(lines.join("\n")).toContain("projeto proj-a:");
    expect(lines.join("\n")).toContain("missão mission-1 (proj-a):");
    expect(lines.join("\n")).toContain("run run-1 [succeeded · aceita]:");
  });
});
