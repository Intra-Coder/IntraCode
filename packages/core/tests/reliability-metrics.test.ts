import { describe, expect, test } from "bun:test";
import {
  RELIABILITY_DEFINITION_CONTENT_V1,
  RELIABILITY_DEFINITION_ID,
  RELIABILITY_DEFINITION_V1,
  RELIABILITY_DEFINITION_VERSION,
  buildReliabilityMetricDefinition,
  computeReliabilityMetrics,
  formatReliabilityMetricLine,
  formatReliabilityMetricsLines,
  parseReliabilityMetricDefinitionRegistration,
  planReliabilityMetricDefinitionVersion,
  reliabilityInputChecksum,
  validateReliabilityMetricDefinitionContent,
  type ReliabilityInput,
  type ReliabilityMetricDefinitionContent,
} from "../index";

const fixedNow = "2026-01-02T00:00:00.000Z";

const fixture: ReliabilityInput = {
  runs: [
    {
      runId: "run-1",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "implement",
      ticketRef: "T-1",
      status: "failed",
      createdAt: "2026-01-01T10:00:00.000Z",
      failure: {
        category: "environment",
        cause: "resource-pressure",
        functionalRegression: false,
      },
    },
    {
      runId: "run-2",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "rework",
      ticketRef: "T-1",
      status: "failed",
      createdAt: "2026-01-01T11:00:00.000Z",
      failure: {
        category: "functional",
        cause: "verification",
        functionalRegression: true,
      },
    },
    {
      runId: "run-3",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "implement",
      ticketRef: "T-2",
      status: "failed",
      createdAt: "2026-01-01T12:00:00.000Z",
      failure: {
        category: "quota",
        cause: "quota",
        functionalRegression: false,
      },
    },
    {
      runId: "run-4",
      projectId: "proj-a",
      missionId: null,
      task: "explore",
      ticketRef: "T-3",
      status: "succeeded",
      createdAt: "2026-01-01T13:00:00.000Z",
      failure: null,
    },
    {
      runId: "run-5",
      projectId: "proj-b",
      missionId: "mission-2",
      task: "rework",
      ticketRef: "T-4",
      status: "blocked",
      createdAt: "2026-01-01T14:00:00.000Z",
      failure: {
        category: "environment",
        cause: "network",
        functionalRegression: false,
      },
    },
  ],
};

describe("versioned regression and infrastructure incident metrics", () => {
  test("exposes a versioned deterministic definition for regressions and infrastructure incidents", () => {
    expect(RELIABILITY_DEFINITION_ID).toBe("reliability");
    expect(RELIABILITY_DEFINITION_VERSION).toBe(1);
    expect(RELIABILITY_DEFINITION_V1.id).toBe("reliability");
    expect(RELIABILITY_DEFINITION_V1.version).toBe(1);
    expect(RELIABILITY_DEFINITION_V1.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(RELIABILITY_DEFINITION_V1.formulas).sort()).toEqual([
      "functionalRegressions",
      "infrastructureIncidents",
    ]);
    expect(RELIABILITY_DEFINITION_V1.parameters).toMatchObject({
      functionalCategories: ["functional"],
      infrastructureCategories: ["environment"],
    });
    expect(RELIABILITY_DEFINITION_V1.aggregation.scopes).toEqual([
      "run",
      "project",
      "mission",
    ]);
  });

  test("computes regressions and infrastructure incidents separately aggregated by Run, project and Mission", () => {
    const result = computeReliabilityMetrics(fixture, { now: fixedNow });
    expect(result.generatedAt).toBe(fixedNow);
    expect(result.scope).toEqual({ kind: "global", id: null });
    expect(result.definition.id).toBe("reliability");
    expect(result.definition.version).toBe(1);
    expect(result.definition.hash).toBe(RELIABILITY_DEFINITION_V1.hash);
    expect(result.inputChecksum).toMatch(/^[a-f0-9]{64}$/);

    expect(result.summary).toEqual({
      runs: 5,
      failures: 4,
      functionalRegressions: 1,
      infrastructureIncidents: 2,
      otherFailures: 1,
      byCategory: {
        environment: 2,
        quota: 1,
        harness: 0,
        authorization: 0,
        functional: 1,
      },
      byCause: {
        network: 1,
        quota: 1,
        "resource-pressure": 1,
        verification: 1,
      },
    });

    expect(result.byProject).toEqual([
      {
        projectId: "proj-a",
        runs: 4,
        failures: 3,
        functionalRegressions: 1,
        infrastructureIncidents: 1,
        otherFailures: 1,
        byCategory: {
          environment: 1,
          quota: 1,
          harness: 0,
          authorization: 0,
          functional: 1,
        },
        byCause: {
          quota: 1,
          "resource-pressure": 1,
          verification: 1,
        },
      },
      {
        projectId: "proj-b",
        runs: 1,
        failures: 1,
        functionalRegressions: 0,
        infrastructureIncidents: 1,
        otherFailures: 0,
        byCategory: {
          environment: 1,
          quota: 0,
          harness: 0,
          authorization: 0,
          functional: 0,
        },
        byCause: {
          network: 1,
        },
      },
    ]);

    expect(result.byMission).toEqual([
      {
        missionId: "mission-1",
        projectId: "proj-a",
        runs: 3,
        failures: 3,
        functionalRegressions: 1,
        infrastructureIncidents: 1,
        otherFailures: 1,
        byCategory: {
          environment: 1,
          quota: 1,
          harness: 0,
          authorization: 0,
          functional: 1,
        },
        byCause: {
          quota: 1,
          "resource-pressure": 1,
          verification: 1,
        },
      },
      {
        missionId: "mission-2",
        projectId: "proj-b",
        runs: 1,
        failures: 1,
        functionalRegressions: 0,
        infrastructureIncidents: 1,
        otherFailures: 0,
        byCategory: {
          environment: 1,
          quota: 0,
          harness: 0,
          authorization: 0,
          functional: 0,
        },
        byCause: {
          network: 1,
        },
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
      status: "failed",
      createdAt: "2026-01-01T10:00:00.000Z",
      failureCategory: "environment",
      failureCause: "resource-pressure",
      runs: 1,
      failures: 1,
      functionalRegressions: 0,
      infrastructureIncidents: 1,
      otherFailures: 0,
      byCategory: {
        environment: 1,
        quota: 0,
        harness: 0,
        authorization: 0,
        functional: 0,
      },
      byCause: {
        "resource-pressure": 1,
      },
    });
    const healthyRun = result.byRun.find((run) => run.runId === "run-4")!;
    expect(healthyRun).toMatchObject({
      failureCategory: null,
      failureCause: null,
      runs: 1,
      failures: 0,
      functionalRegressions: 0,
      infrastructureIncidents: 0,
      otherFailures: 0,
      byCause: {},
    });
    expect(healthyRun.byCategory).toEqual({
      environment: 0,
      quota: 0,
      harness: 0,
      authorization: 0,
      functional: 0,
    });
  });

  test("environment failures never increment functional regressions and stay as infrastructure incidents", () => {
    const result = computeReliabilityMetrics(
      {
        runs: [
          {
            runId: "env-1",
            projectId: "proj-a",
            missionId: "mission-1",
            createdAt: "2026-01-01T10:00:00.000Z",
            failure: {
              category: "environment",
              cause: "resource-pressure",
              // Malformed input cannot reclassify environment as a regression.
              functionalRegression: true,
            },
          },
          {
            runId: "env-2",
            projectId: "proj-a",
            missionId: "mission-1",
            createdAt: "2026-01-01T10:05:00.000Z",
            failure: {
              category: "environment",
              cause: "host-loss",
              functionalRegression: true,
            },
          },
          {
            runId: "quota-1",
            projectId: "proj-a",
            missionId: "mission-1",
            createdAt: "2026-01-01T10:10:00.000Z",
            failure: {
              category: "quota",
              cause: "quota",
              functionalRegression: false,
            },
          },
        ],
      },
      { now: fixedNow },
    );
    expect(result.summary).toMatchObject({
      runs: 3,
      failures: 3,
      functionalRegressions: 0,
      infrastructureIncidents: 2,
      otherFailures: 1,
    });
    expect(result.byMission[0]).toMatchObject({
      missionId: "mission-1",
      functionalRegressions: 0,
      infrastructureIncidents: 2,
      otherFailures: 1,
    });

    const withFunctional = computeReliabilityMetrics(
      {
        runs: [
          {
            runId: "env-1",
            projectId: "proj-a",
            createdAt: "2026-01-01T10:00:00.000Z",
            failure: { category: "environment", cause: "resource-pressure" },
          },
          {
            runId: "functional-1",
            projectId: "proj-a",
            createdAt: "2026-01-01T10:05:00.000Z",
            failure: { category: "functional", cause: "functional" },
          },
        ],
      },
      { now: fixedNow },
    );
    expect(withFunctional.summary).toMatchObject({
      functionalRegressions: 1,
      infrastructureIncidents: 1,
      otherFailures: 0,
    });
  });

  test("input order does not change results or checksum and malformed rows are ignored", () => {
    const reordered: ReliabilityInput = {
      runs: [...fixture.runs].reverse(),
    };
    expect(reliabilityInputChecksum(reordered)).toBe(
      reliabilityInputChecksum(fixture),
    );
    expect(
      computeReliabilityMetrics(reordered, { now: fixedNow }),
    ).toEqual(computeReliabilityMetrics(fixture, { now: fixedNow }));

    const withMalformed: ReliabilityInput = {
      runs: [
        ...fixture.runs,
        { runId: "", projectId: "proj-a", createdAt: fixedNow },
        {
          runId: "bad-date",
          projectId: "proj-a",
          createdAt: "not-a-date",
        },
        {
          runId: "unknown-failure",
          projectId: "proj-a",
          createdAt: "2026-01-01T15:00:00.000Z",
          failure: { category: "unknown-category", cause: "secret" },
        },
      ],
    };
    expect(
      computeReliabilityMetrics(withMalformed, { now: fixedNow }).summary,
    ).toMatchObject({
      runs: 6,
      failures: 4,
      functionalRegressions: 1,
      infrastructureIncidents: 2,
    });
    const normalized = computeReliabilityMetrics(withMalformed, {
      now: fixedNow,
    });
    const unknownRun = normalized.byRun.find(
      (run) => run.runId === "unknown-failure",
    )!;
    expect(unknownRun).toMatchObject({
      failureCategory: null,
      failureCause: null,
      failures: 0,
      functionalRegressions: 0,
      infrastructureIncidents: 0,
    });
  });

  test("empty history produces explicit zero counts", () => {
    const result = computeReliabilityMetrics({ runs: [] }, { now: fixedNow });
    expect(result.summary).toEqual({
      runs: 0,
      failures: 0,
      functionalRegressions: 0,
      infrastructureIncidents: 0,
      otherFailures: 0,
      byCategory: {
        environment: 0,
        quota: 0,
        harness: 0,
        authorization: 0,
        functional: 0,
      },
      byCause: {},
    });
    expect(result.byRun).toEqual([]);
    expect(result.byProject).toEqual([]);
    expect(result.byMission).toEqual([]);
  });

  test("validates definition content and rejects malformed or overlapping categories", () => {
    expect(
      validateReliabilityMetricDefinitionContent(
        RELIABILITY_DEFINITION_CONTENT_V1,
      ),
    ).toMatchObject({ ok: true });
    expect(
      validateReliabilityMetricDefinitionContent({
        ...RELIABILITY_DEFINITION_CONTENT_V1,
        parameters: {
          functionalCategories: [],
          infrastructureCategories: ["environment"],
        },
      }),
    ).toMatchObject({ ok: false });
    expect(
      validateReliabilityMetricDefinitionContent({
        ...RELIABILITY_DEFINITION_CONTENT_V1,
        parameters: {
          functionalCategories: ["functional", "environment"],
          infrastructureCategories: ["environment"],
        },
      }),
    ).toMatchObject({ ok: false });
    expect(
      validateReliabilityMetricDefinitionContent({
        ...RELIABILITY_DEFINITION_CONTENT_V1,
        parameters: {
          functionalCategories: ["functional"],
          infrastructureCategories: ["not-a-category"],
        },
      }),
    ).toMatchObject({ ok: false });
    expect(
      validateReliabilityMetricDefinitionContent({
        ...RELIABILITY_DEFINITION_CONTENT_V1,
        unexpected: true,
      }),
    ).toMatchObject({ ok: false });
    expect(
      validateReliabilityMetricDefinitionContent({
        ...RELIABILITY_DEFINITION_CONTENT_V1,
        title: "token=SUPERSECRETVALUE123456789",
      }),
    ).toMatchObject({ ok: false });
    const registration = parseReliabilityMetricDefinitionRegistration({
      ...RELIABILITY_DEFINITION_CONTENT_V1,
      version: 2,
    });
    expect(registration).toMatchObject({ ok: true, requestedVersion: 2 });
    expect(
      parseReliabilityMetricDefinitionRegistration({
        ...RELIABILITY_DEFINITION_CONTENT_V1,
        version: 0,
      }),
    ).toMatchObject({ ok: false });
  });

  test("definition changes create new versions and recompute with new categories without altering v1", () => {
    const plannedFirst = planReliabilityMetricDefinitionVersion({
      content: RELIABILITY_DEFINITION_CONTENT_V1,
      existing: [],
    });
    expect(plannedFirst).toMatchObject({
      ok: true,
      action: "created",
      definition: { version: 1, hash: RELIABILITY_DEFINITION_V1.hash },
    });
    const repeated = planReliabilityMetricDefinitionVersion({
      content: RELIABILITY_DEFINITION_CONTENT_V1,
      existing: [RELIABILITY_DEFINITION_V1],
    });
    expect(repeated).toMatchObject({
      ok: true,
      action: "existing",
      definition: { version: 1 },
    });

    const v2Content: ReliabilityMetricDefinitionContent = {
      ...RELIABILITY_DEFINITION_CONTENT_V1,
      title: "Métricas versionadas de regressões e incidentes (v2)",
      parameters: {
        functionalCategories: ["functional"],
        infrastructureCategories: ["environment", "harness"],
      },
    };
    const changed = planReliabilityMetricDefinitionVersion({
      content: v2Content,
      existing: [RELIABILITY_DEFINITION_V1],
    });
    expect(changed.ok).toBe(true);
    if (!changed.ok) return;
    expect(changed.action).toBe("created");
    expect(changed.definition.version).toBe(2);
    expect(changed.definition.hash).not.toBe(RELIABILITY_DEFINITION_V1.hash);
    expect(
      planReliabilityMetricDefinitionVersion({
        content: v2Content,
        existing: [RELIABILITY_DEFINITION_V1],
        requestedVersion: 1,
      }),
    ).toMatchObject({ ok: false, reason: "version-conflict" });
    expect(
      planReliabilityMetricDefinitionVersion({
        content: v2Content,
        existing: [RELIABILITY_DEFINITION_V1],
        requestedVersion: 0,
      }),
    ).toMatchObject({ ok: false, reason: "invalid-version" });

    const v2Definition = buildReliabilityMetricDefinition(v2Content, 2);
    const fixtureWithHarness: ReliabilityInput = {
      runs: [
        ...fixture.runs,
        {
          runId: "run-6",
          projectId: "proj-b",
          missionId: "mission-2",
          createdAt: "2026-01-01T15:00:00.000Z",
          failure: { category: "harness", cause: "harness" },
        },
      ],
    };
    const v1Result = computeReliabilityMetrics(fixtureWithHarness, {
      now: fixedNow,
    });
    const v2Result = computeReliabilityMetrics(fixtureWithHarness, {
      now: fixedNow,
      definition: v2Definition,
    });
    expect(v1Result.summary).toMatchObject({
      functionalRegressions: 1,
      infrastructureIncidents: 2,
      otherFailures: 2,
    });
    expect(v2Result.definition.version).toBe(2);
    expect(v2Result.summary).toMatchObject({
      functionalRegressions: 1,
      infrastructureIncidents: 3,
      otherFailures: 1,
    });
    expect(v2Result.inputChecksum).toBe(v1Result.inputChecksum);
    expect(v2Result.byProject[1]).toMatchObject({
      projectId: "proj-b",
      infrastructureIncidents: 2,
      otherFailures: 0,
    });
  });

  test("formats regressions and infrastructure incidents separately for CLI and dashboard", () => {
    const result = computeReliabilityMetrics(fixture, { now: fixedNow });
    expect(formatReliabilityMetricLine(result)).toBe(
      "Métricas de regressões e incidentes de infraestrutura (reliability v1): regressões funcionais=1 · incidentes de infraestrutura=2 · outras falhas=1",
    );
    const lines = formatReliabilityMetricsLines(result);
    expect(lines[0]).toBe(
      `Métricas de regressões e incidentes de infraestrutura — reliability v1 · hash ${result.definition.hash.slice(0, 12)} · escopo global`,
    );
    const text = lines.join("\n");
    expect(text).toContain(
      "Regressões funcionais: 1 · Incidentes de infraestrutura: 2 · outras falhas: 1 · falhas: 4 · Runs: 5",
    );
    expect(text).toContain(
      "Categorias: ambiente=2 · cota=1 · harness=0 · autorização=0 · funcional=1",
    );
    expect(text).toContain(
      "projeto proj-a: regressões funcionais=1 · incidentes de infraestrutura=1 · outras falhas=1",
    );
    expect(text).toContain(
      "missão mission-1 (proj-a): regressões funcionais=1 · incidentes de infraestrutura=1 · outras falhas=1",
    );
    expect(text).toContain(
      "run run-1 [failed · environment/resource-pressure]: regressões funcionais=0 · incidentes de infraestrutura=1 · outras falhas=0",
    );
  });
});
