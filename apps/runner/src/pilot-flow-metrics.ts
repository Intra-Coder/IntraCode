import assert from "node:assert/strict";
import { join } from "node:path";
import { DELIVERY_FLOW_DEFINITION_CONTENT_V1 } from "@software-factory/core";
import {
  cli,
  client,
  models,
  postStatus,
  psql,
  psqlValue,
  root,
  sqlLiteral,
} from "./pilot-harness";

type FlowMetricsView = {
  definition: {
    id: string;
    version: number;
    hash: string;
    formulas?: Record<string, string>;
    parameters?: Record<string, unknown>;
  };
  scope: { kind: string; id: string | null };
  generatedAt: string;
  inputChecksum: string;
  summary: {
    acceptedDeliveries: number;
    runs: number;
    attempts: number;
    timeToIntegrationMs: number | null;
    timeToIntegrationSamples: number;
    firstReviewApprovalRate: number | null;
    firstReviewApproved: number;
    firstReviewReviewed: number;
    runsPerAcceptedDelivery: number | null;
    timeInReviewAndIntegrationMs: number | null;
    timeInReviewAndIntegrationSamples: number;
  };
  byRun: Array<Record<string, any>>;
  byProject: Array<Record<string, any>>;
  byMission: Array<Record<string, any>>;
};

type MetricSnapshotView = {
  id: string;
  definition: { id: string; version: number; hash: string };
  scope: { kind: string; id: string | null };
  generatedAt: string;
  inputChecksum: string;
  summary: FlowMetricsView["summary"];
  result: FlowMetricsView;
};

export async function verifyVersionedFlowMetrics(): Promise<void> {
  const metricsSecretPrompt = "METRICS-TOP-SECRET-PROMPT-48";
  const metricsSecretError = "METRICS-TOP-SECRET-ERROR-48";
  await client.post("/api/projects", {
    id: "fixture-metrics",
    name: "fixture-metrics",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
      maxConcurrentRuns: 1,
    },
  });
  await client.post("/api/projects", {
    id: "fixture-metrics-b",
    name: "fixture-metrics-b",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
      maxConcurrentRuns: 1,
    },
  });
  await client.post("/api/missions", {
    id: "metrics-mission",
    projectId: "fixture-metrics",
    name: "Metrics Mission",
    scope: { ticketRef: "Intra-Coder/IntraCode#48" },
  });
  await client.post("/api/missions", {
    id: "metrics-mission-b",
    projectId: "fixture-metrics-b",
    name: "Metrics Mission B",
    scope: { ticketRef: "Intra-Coder/IntraCode#48" },
  });

  const runIds = {
    a1: crypto.randomUUID(),
    a2: crypto.randomUUID(),
    a3: crypto.randomUUID(),
    a4Failed: crypto.randomUUID(),
    b1: crypto.randomUUID(),
  };
  const insertRun = (input: {
    id: string;
    projectId: string;
    missionId: string | null;
    task: string;
    ticketRef: string;
    status: string;
    prompt: string;
    error?: string | null;
    attempts: string[];
    createdAt: string;
    startedAt?: string | null;
    finishedAt?: string | null;
  }) => {
    psql(
      `INSERT INTO runs (id, project_id, mission_id, task, ticket_ref, prompt, status, requirements, model_tier, attempts, error, created_at, started_at, finished_at)
       VALUES (
         ${sqlLiteral(input.id)}::uuid,
         ${sqlLiteral(input.projectId)},
         ${input.missionId ? `${sqlLiteral(input.missionId)}` : "NULL"},
         ${sqlLiteral(input.task)},
         ${sqlLiteral(input.ticketRef)},
         ${sqlLiteral(input.prompt)},
         ${sqlLiteral(input.status)},
         '{"diskMb":1,"memoryMb":1,"cpuCores":0.1}'::jsonb,
         'economy',
         ARRAY[${input.attempts.map(sqlLiteral).join(",")}]::text[],
         ${input.error ? sqlLiteral(input.error) : "NULL"},
         ${sqlLiteral(input.createdAt)}::timestamptz,
         ${input.startedAt ? `${sqlLiteral(input.startedAt)}::timestamptz` : "NULL"},
         ${input.finishedAt ? `${sqlLiteral(input.finishedAt)}::timestamptz` : "NULL"}
       )`,
    );
  };
  const insertRunEvent = (
    runId: string,
    type: string,
    data: Record<string, unknown>,
    at: string,
  ) => {
    psql(
      `INSERT INTO events (run_id, type, data, created_at)
       VALUES (
         ${sqlLiteral(runId)}::uuid,
         ${sqlLiteral(type)},
         ${sqlLiteral(JSON.stringify(data))}::jsonb,
         ${sqlLiteral(at)}::timestamptz
       )`,
    );
  };

  insertRun({
    id: runIds.a1,
    projectId: "fixture-metrics",
    missionId: "metrics-mission",
    task: "implement",
    ticketRef: "METRICS-1",
    status: "succeeded",
    prompt: metricsSecretPrompt,
    error: metricsSecretError,
    attempts: ["a1", "a2"],
    createdAt: "2026-02-01T10:00:00.000Z",
    startedAt: "2026-02-01T10:01:00.000Z",
    finishedAt: "2026-02-01T10:10:00.000Z",
  });
  insertRunEvent(
    runIds.a1,
    "acceptance.granted",
    { runId: runIds.a1, projectId: "fixture-metrics", mode: "acceptance" },
    "2026-02-01T10:20:00.000Z",
  );
  insertRunEvent(
    runIds.a1,
    "integration.granted",
    { runId: runIds.a1, projectId: "fixture-metrics", mode: "integration" },
    "2026-02-01T11:00:00.000Z",
  );
  insertRunEvent(
    runIds.a1,
    "review.recorded",
    {
      reviewId: "metrics-review-a1-first",
      reviewedRunId: runIds.a1,
      verdict: "findings",
    },
    "2026-02-01T10:15:00.000Z",
  );
  insertRunEvent(
    runIds.a1,
    "review.recorded",
    {
      reviewId: "metrics-review-a1-second",
      reviewedRunId: runIds.a1,
      verdict: "approved",
    },
    "2026-02-01T10:18:00.000Z",
  );

  insertRun({
    id: runIds.a2,
    projectId: "fixture-metrics",
    missionId: "metrics-mission",
    task: "rework",
    ticketRef: "METRICS-1",
    status: "succeeded",
    prompt: "rework flow fixture",
    attempts: ["b1"],
    createdAt: "2026-02-01T11:30:00.000Z",
    finishedAt: "2026-02-01T11:40:00.000Z",
  });
  insertRunEvent(
    runIds.a2,
    "acceptance.granted",
    { runId: runIds.a2, projectId: "fixture-metrics", mode: "acceptance" },
    "2026-02-01T11:45:00.000Z",
  );
  insertRunEvent(
    runIds.a2,
    "integration.granted",
    { runId: runIds.a2, projectId: "fixture-metrics", mode: "integration" },
    "2026-02-01T12:00:00.000Z",
  );
  insertRunEvent(
    runIds.a2,
    "review.recorded",
    {
      reviewId: "metrics-review-a2-first",
      reviewedRunId: runIds.a2,
      verdict: "approved",
    },
    "2026-02-01T11:42:00.000Z",
  );

  insertRun({
    id: runIds.a3,
    projectId: "fixture-metrics",
    missionId: "metrics-mission",
    task: "rework",
    ticketRef: "METRICS-2",
    status: "succeeded",
    prompt: "accepted without integration fixture",
    attempts: ["c1"],
    createdAt: "2026-02-01T13:30:00.000Z",
    finishedAt: "2026-02-01T13:40:00.000Z",
  });
  insertRunEvent(
    runIds.a3,
    "acceptance.granted",
    { runId: runIds.a3, projectId: "fixture-metrics", mode: "acceptance" },
    "2026-02-01T13:45:00.000Z",
  );
  insertRunEvent(
    runIds.a3,
    "review.recorded",
    {
      reviewId: "metrics-review-a3-first",
      reviewedRunId: runIds.a3,
      verdict: "approved",
    },
    "2026-02-01T13:42:00.000Z",
  );

  insertRun({
    id: runIds.a4Failed,
    projectId: "fixture-metrics",
    missionId: null,
    task: "explore",
    ticketRef: "METRICS-REFUSED",
    status: "failed",
    prompt: "failed rejected delivery fixture",
    error: metricsSecretError,
    attempts: ["d1"],
    createdAt: "2026-02-01T14:00:00.000Z",
    finishedAt: "2026-02-01T14:05:00.000Z",
  });
  insertRunEvent(
    runIds.a4Failed,
    "acceptance.refused",
    {
      runId: runIds.a4Failed,
      projectId: "fixture-metrics",
      mode: "acceptance",
      reasons: ["run-not-succeeded"],
    },
    "2026-02-01T14:06:00.000Z",
  );

  insertRun({
    id: runIds.b1,
    projectId: "fixture-metrics-b",
    missionId: "metrics-mission-b",
    task: "rework",
    ticketRef: "METRICS-3",
    status: "succeeded",
    prompt: "other project fixture",
    attempts: ["e1", "e2", "e3"],
    createdAt: "2026-02-01T12:30:00.000Z",
    finishedAt: "2026-02-01T12:40:00.000Z",
  });
  insertRunEvent(
    runIds.b1,
    "acceptance.granted",
    { runId: runIds.b1, projectId: "fixture-metrics-b", mode: "acceptance" },
    "2026-02-01T12:50:00.000Z",
  );
  insertRunEvent(
    runIds.b1,
    "review.recorded",
    {
      reviewId: "metrics-review-b1-first",
      reviewedRunId: runIds.b1,
      verdict: "approved",
    },
    "2026-02-01T12:45:00.000Z",
  );

  const projectA = await client.get<FlowMetricsView>(
    "/api/metrics?projectId=fixture-metrics",
  );
  assert.equal(projectA.definition.id, "delivery-flow");
  assert.equal(projectA.definition.version, 1);
  assert.equal(projectA.definition.hash.length, 64);
  assert.deepEqual(projectA.scope, { kind: "project", id: "fixture-metrics" });
  assert.deepEqual(projectA.summary, {
    acceptedDeliveries: 3,
    runs: 4,
    attempts: 5,
    timeToIntegrationMs: 2_700_000,
    timeToIntegrationSamples: 2,
    firstReviewApprovalRate: 0.6667,
    firstReviewApproved: 2,
    firstReviewReviewed: 3,
    runsPerAcceptedDelivery: 1.3333,
    timeInReviewAndIntegrationMs: 1_500_000,
    timeInReviewAndIntegrationSamples: 3,
  });
  const projectAContent = JSON.stringify(projectA);
  assert(!projectAContent.includes(metricsSecretPrompt));
  assert(!projectAContent.includes(metricsSecretError));

  const missionA = await client.get<FlowMetricsView>(
    "/api/metrics?missionId=metrics-mission",
  );
  assert.deepEqual(missionA.scope, { kind: "mission", id: "metrics-mission" });
  assert.deepEqual(missionA.summary, {
    acceptedDeliveries: 3,
    runs: 3,
    attempts: 4,
    timeToIntegrationMs: 2_700_000,
    timeToIntegrationSamples: 2,
    firstReviewApprovalRate: 0.6667,
    firstReviewApproved: 2,
    firstReviewReviewed: 3,
    runsPerAcceptedDelivery: 1,
    timeInReviewAndIntegrationMs: 1_500_000,
    timeInReviewAndIntegrationSamples: 3,
  });

  const projectB = await client.get<FlowMetricsView>(
    "/api/metrics?projectId=fixture-metrics-b",
  );
  assert.deepEqual(projectB.summary, {
    acceptedDeliveries: 1,
    runs: 1,
    attempts: 3,
    timeToIntegrationMs: null,
    timeToIntegrationSamples: 0,
    firstReviewApprovalRate: 1,
    firstReviewApproved: 1,
    firstReviewReviewed: 1,
    runsPerAcceptedDelivery: 1,
    timeInReviewAndIntegrationMs: 600_000,
    timeInReviewAndIntegrationSamples: 1,
  });

  const runMetrics = await client.get<FlowMetricsView>(
    `/api/metrics?runId=${runIds.a1}`,
  );
  assert.deepEqual(runMetrics.scope, { kind: "run", id: runIds.a1 });
  assert.equal(runMetrics.byRun.length, 1);
  assert.equal(runMetrics.summary.acceptedDeliveries, 1);
  assert.equal(runMetrics.summary.runs, 1);
  assert.equal(runMetrics.summary.attempts, 2);
  assert.equal(runMetrics.summary.timeToIntegrationMs, 3_600_000);
  assert.equal(runMetrics.summary.firstReviewApprovalRate, 0);
  assert.equal(runMetrics.summary.runsPerAcceptedDelivery, 1);
  assert.equal(runMetrics.summary.timeInReviewAndIntegrationMs, 3_000_000);
  assert.equal(runMetrics.byRun[0]?.accepted, true);
  assert.equal(runMetrics.byRun[0]?.acceptanceState, "delivery-accepted");

  const failedRunMetrics = await client.get<FlowMetricsView>(
    `/api/metrics?runId=${runIds.a4Failed}`,
  );
  assert.equal(failedRunMetrics.summary.acceptedDeliveries, 0);
  assert.equal(failedRunMetrics.summary.runsPerAcceptedDelivery, null);
  assert.equal(failedRunMetrics.summary.firstReviewApprovalRate, null);
  assert.equal(failedRunMetrics.summary.timeToIntegrationMs, null);
  assert.equal(failedRunMetrics.byRun[0]?.accepted, false);

  const globalMetrics = await client.get<FlowMetricsView>("/api/metrics");
  assert.equal(globalMetrics.definition.version, 1);
  const projectARow = globalMetrics.byProject.find(
    (entry) => entry.projectId === "fixture-metrics",
  );
  assert(projectARow);
  assert.equal(projectARow.acceptedDeliveries, 3);
  assert.equal(projectARow.runs, 4);
  assert.equal(projectARow.timeInReviewAndIntegrationMs, 1_500_000);
  const missionARow = globalMetrics.byMission.find(
    (entry) => entry.missionId === "metrics-mission",
  );
  assert(missionARow);
  assert.equal(missionARow.projectId, "fixture-metrics");
  assert.equal(missionARow.runs, 3);
  assert.equal(missionARow.runsPerAcceptedDelivery, 1);
  assert(
    globalMetrics.byRun.some(
      (entry) =>
        entry.runId === runIds.a1 &&
        entry.attempts === 2 &&
        entry.accepted === true,
    ),
  );
  assert(
    globalMetrics.byRun.some(
      (entry) => entry.runId === runIds.a4Failed && entry.accepted === false,
    ),
  );
  assert(!JSON.stringify(globalMetrics).includes(metricsSecretPrompt));
  assert(!JSON.stringify(globalMetrics).includes(metricsSecretError));

  const snapshotV1 = await client.post<MetricSnapshotView>(
    "/api/metrics/snapshots",
    { projectId: "fixture-metrics" },
  );
  assert.equal(snapshotV1.definition.version, 1);
  assert.equal(snapshotV1.definition.hash, projectA.definition.hash);
  assert.deepEqual(snapshotV1.summary, projectA.summary);
  assert.equal(snapshotV1.scope.kind, "project");
  assert.equal(snapshotV1.scope.id, "fixture-metrics");
  assert(!JSON.stringify(snapshotV1).includes(metricsSecretPrompt));
  assert(!JSON.stringify(snapshotV1).includes(metricsSecretError));

  const definitionsBefore = await client.get<Array<Record<string, any>>>(
    "/api/metric-definitions",
  );
  assert(
    definitionsBefore.some(
      (entry) => entry.id === "delivery-flow" && entry.version === 1,
    ),
  );

  const v2Content = {
    ...DELIVERY_FLOW_DEFINITION_CONTENT_V1,
    title: "Métricas versionadas de entrega e fluxo (v2)",
    parameters: {
      ...DELIVERY_FLOW_DEFINITION_CONTENT_V1.parameters,
      durationAggregate: "median",
      ratioRoundingDigits: 2,
    },
  };
  const registeredV2 = await client.post<Record<string, any>>(
    "/api/metric-definitions",
    v2Content,
  );
  assert.equal(registeredV2.id, "delivery-flow");
  assert.equal(registeredV2.version, 2);
  assert.equal(registeredV2.parameters.durationAggregate, "median");
  assert.notEqual(registeredV2.hash, projectA.definition.hash);
  const repeatedV2 = await client.post<Record<string, any>>(
    "/api/metric-definitions",
    v2Content,
  );
  assert.equal(repeatedV2.version, 2);
  const conflictV1 = await postStatus("/api/metric-definitions", {
    ...v2Content,
    version: 1,
  });
  assert.equal(conflictV1.status, 409);
  assert((conflictV1.body.reasons as string[]).includes("version-conflict"));
  const invalidDefinition = await postStatus("/api/metric-definitions", {
    ...v2Content,
    parameters: { ...v2Content.parameters, acceptedStates: [] },
  });
  assert.equal(invalidDefinition.status, 400);

  const latestProjectA = await client.get<FlowMetricsView>(
    "/api/metrics?projectId=fixture-metrics",
  );
  assert.equal(latestProjectA.definition.version, 2);
  assert.equal(latestProjectA.summary.timeInReviewAndIntegrationMs, 1_200_000);
  assert.equal(latestProjectA.summary.firstReviewApprovalRate, 0.67);
  assert.equal(latestProjectA.summary.runsPerAcceptedDelivery, 1.33);

  const pinnedProjectA = await client.get<FlowMetricsView>(
    "/api/metrics?projectId=fixture-metrics&definitionVersion=1",
  );
  assert.equal(pinnedProjectA.definition.version, 1);
  assert.equal(pinnedProjectA.definition.hash, projectA.definition.hash);
  assert.deepEqual(pinnedProjectA.summary, projectA.summary);

  const snapshotV2 = await client.post<MetricSnapshotView>(
    "/api/metrics/snapshots",
    { projectId: "fixture-metrics" },
  );
  assert.equal(snapshotV2.definition.version, 2);
  assert.equal(snapshotV2.summary.timeInReviewAndIntegrationMs, 1_200_000);
  assert.equal(snapshotV2.summary.firstReviewApprovalRate, 0.67);

  const snapshots = await client.get<MetricSnapshotView[]>(
    "/api/metrics/snapshots?projectId=fixture-metrics",
  );
  assert.equal(snapshots.length, 2);
  const storedV1 = snapshots.find((entry) => entry.id === snapshotV1.id);
  assert(storedV1);
  assert.equal(storedV1.definition.version, 1);
  assert.equal(storedV1.definition.hash, projectA.definition.hash);
  assert.deepEqual(storedV1.summary, projectA.summary);
  assert.deepEqual(storedV1.result.summary, projectA.summary);
  const storedV1ById = await client.get<MetricSnapshotView>(
    `/api/metrics/snapshots/${snapshotV1.id}`,
  );
  assert.deepEqual(storedV1ById, storedV1);
  const storedSnapshotsContent = JSON.stringify(snapshots);
  assert(!storedSnapshotsContent.includes(metricsSecretPrompt));
  assert(!storedSnapshotsContent.includes(metricsSecretError));

  const metricsEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >(
    "/api/events?types=metric-definition.recorded,metric-snapshot.recorded&limit=100",
  );
  assert(
    metricsEvents.some(
      (event) =>
        event.type === "metric-definition.recorded" &&
        event.data.definitionId === "delivery-flow" &&
        event.data.version === 2,
    ),
  );
  assert(
    metricsEvents.some(
      (event) =>
        event.type === "metric-snapshot.recorded" &&
        event.data.snapshotId === snapshotV1.id &&
        event.data.definitionVersion === 1,
    ),
  );
  assert(!JSON.stringify(metricsEvents).includes(metricsSecretPrompt));
  assert(!JSON.stringify(metricsEvents).includes(metricsSecretError));
  assert.equal(
    psqlValue(
      "SELECT count(*) FROM metric_snapshots WHERE scope_kind='project' AND scope_id='fixture-metrics'",
    ),
    "2",
  );
  assert.equal(
    psqlValue(
      "SELECT string_agg(definition_version::text || ':' || definition_hash, ',' ORDER BY definition_version) FROM metric_snapshots WHERE scope_kind='project' AND scope_id='fixture-metrics'",
    ),
    `1:${projectA.definition.hash},2:${registeredV2.hash}`,
  );
  const snapshotRows = psqlValue(
    "SELECT coalesce(string_agg(result::text, E'\\n'), '') FROM metric_snapshots WHERE scope_kind='project' AND scope_id='fixture-metrics'",
  );
  assert(snapshotRows.includes("timeInReviewAndIntegrationMs"));
  assert(!snapshotRows.includes(metricsSecretPrompt));
  assert(!snapshotRows.includes(metricsSecretError));

  const cliMetricsV1 = cli(
    "metrics",
    "--project",
    "fixture-metrics",
    "--definition-version",
    "1",
  );
  assert(cliMetricsV1.includes("delivery-flow v1"));
  assert(
    cliMetricsV1.includes("Entregas aceitas: 3 · Runs: 4 · tentativas: 5"),
  );
  assert(cliMetricsV1.includes("Tempo até integração: 45m 0s (2 amostras)"));
  assert(cliMetricsV1.includes("Aprovação na primeira revisão: 66.7% (2/3)"));
  assert(cliMetricsV1.includes("Runs por entrega aceita: 1.33"));
  assert(
    cliMetricsV1.includes("Tempo em revisão e integração: 25m 0s (3 amostras)"),
  );
  assert(cliMetricsV1.includes("projeto fixture-metrics:"));
  assert(cliMetricsV1.includes(`run ${runIds.a1} [`));
  assert(!cliMetricsV1.includes(metricsSecretPrompt));
  assert(!cliMetricsV1.includes(metricsSecretError));

  const cliMetricsJson = JSON.parse(
    cli("metrics", "--mission", "metrics-mission", "--json"),
  ) as FlowMetricsView;
  assert.equal(cliMetricsJson.definition.version, 2);
  assert.deepEqual(cliMetricsJson.scope, {
    kind: "mission",
    id: "metrics-mission",
  });
  assert.equal(cliMetricsJson.summary.timeInReviewAndIntegrationMs, 1_200_000);
  assert.equal(cliMetricsJson.summary.firstReviewApprovalRate, 0.67);

  const statusWithMetrics = await client.get<{
    flowMetrics?: FlowMetricsView;
  }>("/api/status");
  assert.equal(statusWithMetrics.flowMetrics?.definition.version, 2);
  const statusProjectRow = statusWithMetrics.flowMetrics?.byProject.find(
    (entry) => entry.projectId === "fixture-metrics",
  );
  assert(statusProjectRow);
  assert.equal(statusProjectRow.timeInReviewAndIntegrationMs, 1_200_000);
  assert.equal(statusProjectRow.firstReviewApprovalRate, 0.67);
  const statusCliText = cli("status");
  assert(
    statusCliText.includes("Métricas de entrega e fluxo (delivery-flow v2):"),
  );
  const statusCliJson = JSON.parse(cli("status", "--json")) as {
    flowMetrics?: FlowMetricsView;
  };
  assert.equal(statusCliJson.flowMetrics?.definition.version, 2);
  const flowPayload = JSON.stringify(statusWithMetrics.flowMetrics);
  assert(!flowPayload.includes(metricsSecretPrompt));
  assert(!flowPayload.includes(metricsSecretError));
}
