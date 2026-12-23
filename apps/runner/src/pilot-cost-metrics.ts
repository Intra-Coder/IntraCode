import assert from "node:assert/strict";
import { join } from "node:path";
import type { CostPerAcceptedDeliveryMetricsResult } from "@software-factory/core";

export interface CostMetricsPilotContext {
  root: string;
  url: string;
  client: {
    get<T>(path: string): Promise<T>;
    post<T>(path: string, body: unknown): Promise<T>;
  };
  cli: (...args: string[]) => string;
  psql: (statement: string) => void;
  sqlLiteral: (value: string) => string;
}

export async function runCostMetricsPilot(
  ctx: CostMetricsPilotContext,
): Promise<void> {
  const { root, url, client, cli, psql, sqlLiteral } = ctx;
  const promptSecret = "COST-METRICS-PROMPT-SECRET-50";
  const errorSecret = "COST-METRICS-ERROR-SECRET-50";

  await client.post("/api/projects", {
    id: "fixture-cost-metrics",
    name: "fixture-cost-metrics",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: ["fixture/model-a#low"],
      maxConcurrentRuns: 1,
    },
  });
  await client.post("/api/projects", {
    id: "fixture-cost-metrics-b",
    name: "fixture-cost-metrics-b",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: ["fixture/model-a#low"],
      maxConcurrentRuns: 1,
    },
  });
  await client.post("/api/missions", {
    id: "cost-mission",
    projectId: "fixture-cost-metrics",
    name: "Cost Mission",
    scope: { ticketRef: "Intra-Coder/IntraCode#50" },
  });
  await client.post("/api/missions", {
    id: "cost-mission-b",
    projectId: "fixture-cost-metrics-b",
    name: "Cost Mission B",
    scope: { ticketRef: "Intra-Coder/IntraCode#50" },
  });

  const runIds = {
    a1FallbackAccepted: crypto.randomUUID(),
    a2Accepted: crypto.randomUUID(),
    a3Rejected: crypto.randomUUID(),
    a4Partial: crypto.randomUUID(),
    b1Accepted: crypto.randomUUID(),
    b2AcceptedNoMission: crypto.randomUUID(),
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
    finishedAt?: string | null;
  }) => {
    psql(
      `INSERT INTO runs (id, project_id, mission_id, task, ticket_ref, prompt, status, requirements, model_tier, attempts, error, created_at, started_at, finished_at)
       VALUES (
         ${sqlLiteral(input.id)}::uuid,
         ${sqlLiteral(input.projectId)},
         ${input.missionId ? sqlLiteral(input.missionId) : "NULL"},
         ${sqlLiteral(input.task)},
         ${sqlLiteral(input.ticketRef)},
         ${sqlLiteral(input.prompt)},
         ${sqlLiteral(input.status)},
         '{"diskMb":1,"memoryMb":1,"cpuCores":0.1}'::jsonb,
         'economy',
         ARRAY[${input.attempts.map((attempt) => sqlLiteral(attempt)).join(",")}]::text[],
         ${input.error ? sqlLiteral(input.error) : "NULL"},
         ${sqlLiteral(input.createdAt)}::timestamptz,
         ${sqlLiteral(input.createdAt)}::timestamptz,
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
  const insertUsage = (input: {
    runId: string;
    projectId: string;
    missionId: string | null;
    task: string;
    attempt: number;
    costUsd: number;
    outcome: string;
    failureCause?: string | null;
    reportedAt: string;
  }) => {
    psql(
      `INSERT INTO attempt_usage (
         id, run_id, project_id, mission_id, task, attempt, runner_id, harness,
         provider, model, effort, spec, input_tokens, output_tokens,
         reasoning_tokens, cache_read_tokens, cache_write_tokens, total_tokens,
         cost_usd, duration_ms, outcome, failure_cause, reported_at
       ) VALUES (
         ${sqlLiteral(crypto.randomUUID())}::uuid,
         ${sqlLiteral(input.runId)}::uuid,
         ${sqlLiteral(input.projectId)},
         ${input.missionId ? sqlLiteral(input.missionId) : "NULL"},
         ${sqlLiteral(input.task)},
         ${input.attempt},
         'fixture-runner',
         'fixture',
         'fixture',
         'model-a',
         'low',
         'fixture/model-a#low',
         100,
         20,
         5,
         0,
         0,
         125,
         ${input.costUsd},
         1000,
         ${sqlLiteral(input.outcome)},
         ${input.failureCause ? sqlLiteral(input.failureCause) : "NULL"},
         ${sqlLiteral(input.reportedAt)}::timestamptz
       )`,
    );
  };

  // Accepted Run with Fallback: attempt 1 failed by quota exhaustion and
  // attempt 2 succeeded; both real costs belong to the accepted delivery.
  insertRun({
    id: runIds.a1FallbackAccepted,
    projectId: "fixture-cost-metrics",
    missionId: "cost-mission",
    task: "implement",
    ticketRef: "COST-1",
    status: "succeeded",
    prompt: `accepted fallback ${promptSecret}`,
    error: errorSecret,
    attempts: ["a1", "a2"],
    createdAt: "2026-03-01T10:00:00.000Z",
    finishedAt: "2026-03-01T10:10:00.000Z",
  });
  insertRunEvent(
    runIds.a1FallbackAccepted,
    "acceptance.granted",
    {
      runId: runIds.a1FallbackAccepted,
      projectId: "fixture-cost-metrics",
      mode: "acceptance",
    },
    "2026-03-01T10:20:00.000Z",
  );
  insertUsage({
    runId: runIds.a1FallbackAccepted,
    projectId: "fixture-cost-metrics",
    missionId: "cost-mission",
    task: "implement",
    attempt: 1,
    costUsd: 0.03,
    outcome: "failed",
    failureCause: "quota-exhausted",
    reportedAt: "2026-03-01T10:05:00.000Z",
  });
  insertUsage({
    runId: runIds.a1FallbackAccepted,
    projectId: "fixture-cost-metrics",
    missionId: "cost-mission",
    task: "implement",
    attempt: 2,
    costUsd: 0.07,
    outcome: "succeeded",
    reportedAt: "2026-03-01T10:10:00.000Z",
  });

  insertRun({
    id: runIds.a2Accepted,
    projectId: "fixture-cost-metrics",
    missionId: "cost-mission",
    task: "rework",
    ticketRef: "COST-1",
    status: "succeeded",
    prompt: "accepted rework fixture",
    attempts: ["b1"],
    createdAt: "2026-03-01T11:00:00.000Z",
    finishedAt: "2026-03-01T11:10:00.000Z",
  });
  insertRunEvent(
    runIds.a2Accepted,
    "acceptance.granted",
    {
      runId: runIds.a2Accepted,
      projectId: "fixture-cost-metrics",
      mode: "acceptance",
    },
    "2026-03-01T11:20:00.000Z",
  );
  insertUsage({
    runId: runIds.a2Accepted,
    projectId: "fixture-cost-metrics",
    missionId: "cost-mission",
    task: "rework",
    attempt: 1,
    costUsd: 0.05,
    outcome: "succeeded",
    reportedAt: "2026-03-01T11:10:00.000Z",
  });

  // Rejected delivery: failed Run with acceptance.refused. Its cost enters the
  // numerator but it never counts as an accepted delivery.
  insertRun({
    id: runIds.a3Rejected,
    projectId: "fixture-cost-metrics",
    missionId: "cost-mission",
    task: "implement",
    ticketRef: "COST-2",
    status: "failed",
    prompt: "rejected delivery fixture",
    error: errorSecret,
    attempts: ["c1"],
    createdAt: "2026-03-01T12:00:00.000Z",
    finishedAt: "2026-03-01T12:05:00.000Z",
  });
  insertRunEvent(
    runIds.a3Rejected,
    "acceptance.refused",
    {
      runId: runIds.a3Rejected,
      projectId: "fixture-cost-metrics",
      mode: "acceptance",
      reasons: ["run-not-succeeded"],
    },
    "2026-03-01T12:06:00.000Z",
  );
  insertUsage({
    runId: runIds.a3Rejected,
    projectId: "fixture-cost-metrics",
    missionId: "cost-mission",
    task: "implement",
    attempt: 1,
    costUsd: 0.04,
    outcome: "failed",
    reportedAt: "2026-03-01T12:05:00.000Z",
  });

  // Partial delivery: integrated without acceptance (delivery-integrated), so
  // it is not accepted and its cost still enters the numerator.
  insertRun({
    id: runIds.a4Partial,
    projectId: "fixture-cost-metrics",
    missionId: null,
    task: "implement",
    ticketRef: "COST-3",
    status: "succeeded",
    prompt: "partial integrated delivery fixture",
    attempts: ["d1"],
    createdAt: "2026-03-01T13:00:00.000Z",
    finishedAt: "2026-03-01T13:10:00.000Z",
  });
  insertRunEvent(
    runIds.a4Partial,
    "integration.granted",
    {
      runId: runIds.a4Partial,
      projectId: "fixture-cost-metrics",
      mode: "integration",
    },
    "2026-03-01T13:30:00.000Z",
  );
  insertUsage({
    runId: runIds.a4Partial,
    projectId: "fixture-cost-metrics",
    missionId: null,
    task: "implement",
    attempt: 1,
    costUsd: 0.02,
    outcome: "succeeded",
    reportedAt: "2026-03-01T13:10:00.000Z",
  });

  insertRun({
    id: runIds.b1Accepted,
    projectId: "fixture-cost-metrics-b",
    missionId: "cost-mission-b",
    task: "rework",
    ticketRef: "COST-4",
    status: "succeeded",
    prompt: "other project accepted fixture",
    attempts: ["e1"],
    createdAt: "2026-03-01T14:00:00.000Z",
    finishedAt: "2026-03-01T14:10:00.000Z",
  });
  insertRunEvent(
    runIds.b1Accepted,
    "acceptance.granted",
    {
      runId: runIds.b1Accepted,
      projectId: "fixture-cost-metrics-b",
      mode: "acceptance",
    },
    "2026-03-01T14:20:00.000Z",
  );
  insertUsage({
    runId: runIds.b1Accepted,
    projectId: "fixture-cost-metrics-b",
    missionId: "cost-mission-b",
    task: "rework",
    attempt: 1,
    costUsd: 0.06,
    outcome: "succeeded",
    reportedAt: "2026-03-01T14:10:00.000Z",
  });

  // Accepted Run without a Mission: enters global/project scopes, not byMission.
  insertRun({
    id: runIds.b2AcceptedNoMission,
    projectId: "fixture-cost-metrics-b",
    missionId: null,
    task: "implement",
    ticketRef: "COST-5",
    status: "succeeded",
    prompt: "accepted without mission fixture",
    attempts: ["f1"],
    createdAt: "2026-03-01T15:00:00.000Z",
    finishedAt: "2026-03-01T15:10:00.000Z",
  });
  insertRunEvent(
    runIds.b2AcceptedNoMission,
    "acceptance.granted",
    {
      runId: runIds.b2AcceptedNoMission,
      projectId: "fixture-cost-metrics-b",
      mode: "acceptance",
    },
    "2026-03-01T15:20:00.000Z",
  );
  insertUsage({
    runId: runIds.b2AcceptedNoMission,
    projectId: "fixture-cost-metrics-b",
    missionId: null,
    task: "implement",
    attempt: 1,
    costUsd: 0.01,
    outcome: "succeeded",
    reportedAt: "2026-03-01T15:10:00.000Z",
  });

  const projectA = await client.get<CostPerAcceptedDeliveryMetricsResult>(
    "/api/metrics/cost-per-accepted-delivery?projectId=fixture-cost-metrics",
  );
  assert.equal(projectA.definition.id, "cost-per-accepted-delivery");
  assert.equal(projectA.definition.version, 1);
  assert.equal(projectA.definition.hash.length, 64);
  assert.deepEqual(projectA.scope, {
    kind: "project",
    id: "fixture-cost-metrics",
  });
  assert.deepEqual(projectA.summary, {
    acceptedDeliveries: 2,
    runs: 4,
    runsWithoutAcceptedDelivery: 2,
    attempts: 5,
    totalCostUsd: 0.21,
    costPerAcceptedDeliveryUsd: 0.105,
  });
  assert(projectA.byProject.some((entry) => entry.projectId === "fixture-cost-metrics"));
  const projectAMission = projectA.byMission.find(
    (entry) => entry.missionId === "cost-mission",
  );
  assert(projectAMission);
  assert.equal(projectAMission.projectId, "fixture-cost-metrics");
  assert.equal(projectAMission.totalCostUsd, 0.19);
  assert.equal(projectAMission.costPerAcceptedDeliveryUsd, 0.095);
  const acceptedFallbackRun = projectA.byRun.find(
    (entry) => entry.runId === runIds.a1FallbackAccepted,
  );
  assert(acceptedFallbackRun);
  assert.equal(acceptedFallbackRun.accepted, true);
  assert.equal(acceptedFallbackRun.acceptanceState, "delivery-accepted");
  assert.equal(acceptedFallbackRun.attempts, 2);
  assert.equal(acceptedFallbackRun.totalCostUsd, 0.1);
  assert.equal(acceptedFallbackRun.costPerAcceptedDeliveryUsd, 0.1);
  const rejectedRun = projectA.byRun.find(
    (entry) => entry.runId === runIds.a3Rejected,
  );
  assert(rejectedRun);
  assert.equal(rejectedRun.accepted, false);
  assert.equal(rejectedRun.acceptanceState, "run-closed");
  assert.equal(rejectedRun.totalCostUsd, 0.04);
  assert.equal(rejectedRun.costPerAcceptedDeliveryUsd, null);
  const partialRun = projectA.byRun.find(
    (entry) => entry.runId === runIds.a4Partial,
  );
  assert(partialRun);
  assert.equal(partialRun.accepted, false);
  assert.equal(partialRun.acceptanceState, "delivery-integrated");
  assert.equal(partialRun.totalCostUsd, 0.02);
  assert.equal(partialRun.costPerAcceptedDeliveryUsd, null);
  assert(!JSON.stringify(projectA).includes(promptSecret));
  assert(!JSON.stringify(projectA).includes(errorSecret));

  const missionA = await client.get<CostPerAcceptedDeliveryMetricsResult>(
    "/api/metrics/cost-per-accepted-delivery?missionId=cost-mission",
  );
  assert.deepEqual(missionA.scope, { kind: "mission", id: "cost-mission" });
  assert.deepEqual(missionA.summary, {
    acceptedDeliveries: 2,
    runs: 3,
    runsWithoutAcceptedDelivery: 1,
    attempts: 4,
    totalCostUsd: 0.19,
    costPerAcceptedDeliveryUsd: 0.095,
  });

  const projectB = await client.get<CostPerAcceptedDeliveryMetricsResult>(
    "/api/metrics/cost-per-accepted-delivery?projectId=fixture-cost-metrics-b",
  );
  assert.deepEqual(projectB.summary, {
    acceptedDeliveries: 2,
    runs: 2,
    runsWithoutAcceptedDelivery: 0,
    attempts: 2,
    totalCostUsd: 0.07,
    costPerAcceptedDeliveryUsd: 0.035,
  });
  assert.equal(
    projectB.byMission.some(
      (entry) => entry.missionId === "cost-mission-b" && entry.projectId === "fixture-cost-metrics-b",
    ),
    true,
  );
  assert.equal(
    projectB.byMission.some(
      (entry) => entry.missionId === runIds.b2AcceptedNoMission,
    ),
    false,
  );

  const runA1 = await client.get<CostPerAcceptedDeliveryMetricsResult>(
    `/api/metrics/cost-per-accepted-delivery?runId=${runIds.a1FallbackAccepted}`,
  );
  assert.deepEqual(runA1.scope, {
    kind: "run",
    id: runIds.a1FallbackAccepted,
  });
  assert.equal(runA1.byRun.length, 1);
  assert.equal(runA1.summary.attempts, 2);
  assert.equal(runA1.summary.totalCostUsd, 0.1);
  assert.equal(runA1.summary.costPerAcceptedDeliveryUsd, 0.1);

  const runRejected = await client.get<CostPerAcceptedDeliveryMetricsResult>(
    `/api/metrics/cost-per-accepted-delivery?runId=${runIds.a3Rejected}`,
  );
  assert.equal(runRejected.summary.acceptedDeliveries, 0);
  assert.equal(runRejected.summary.totalCostUsd, 0.04);
  assert.equal(runRejected.summary.costPerAcceptedDeliveryUsd, null);
  assert.equal(runRejected.byRun[0]?.accepted, false);

  const global = await client.get<CostPerAcceptedDeliveryMetricsResult>(
    "/api/metrics/cost-per-accepted-delivery",
  );
  assert.equal(global.definition.version, 1);
  const globalProjectA = global.byProject.find(
    (entry) => entry.projectId === "fixture-cost-metrics",
  );
  assert(globalProjectA);
  assert.equal(globalProjectA.totalCostUsd, 0.21);
  assert.equal(globalProjectA.costPerAcceptedDeliveryUsd, 0.105);
  const globalMissionA = global.byMission.find(
    (entry) => entry.missionId === "cost-mission",
  );
  assert(globalMissionA);
  assert.equal(globalMissionA.totalCostUsd, 0.19);
  assert.equal(globalMissionA.costPerAcceptedDeliveryUsd, 0.095);
  assert.equal(
    global.byRun.find(
      (entry) => entry.runId === runIds.a1FallbackAccepted,
    )?.attempts,
    2,
  );
  // The global scope also contains Runs from earlier pilot scenarios; ensure
  // the deterministic aggregate identities still hold over the whole scope.
  assert.equal(
    global.summary.runs,
    global.byProject.reduce((sum, entry) => sum + entry.runs, 0),
  );
  assert.equal(
    global.summary.acceptedDeliveries,
    global.byProject.reduce(
      (sum, entry) => sum + entry.acceptedDeliveries,
      0,
    ),
  );
  assert.equal(
    global.summary.totalCostUsd,
    Number(
      global.byProject
        .reduce((sum, entry) => sum + entry.totalCostUsd, 0)
        .toFixed(6),
    ),
  );
  assert.equal(
    global.summary.costPerAcceptedDeliveryUsd,
    global.summary.acceptedDeliveries > 0
      ? Number(
          (
            global.summary.totalCostUsd / global.summary.acceptedDeliveries
          ).toFixed(6),
        )
      : null,
  );
  assert(!JSON.stringify(global).includes(promptSecret));
  assert(!JSON.stringify(global).includes(errorSecret));

  const unknownVersion = await fetch(
    `${url}/api/metrics/cost-per-accepted-delivery?definitionVersion=2`,
  );
  assert.equal(unknownVersion.status, 404);
  const mixedScopes = await fetch(
    `${url}/api/metrics/cost-per-accepted-delivery?projectId=fixture-cost-metrics&runId=${runIds.a1FallbackAccepted}`,
  );
  assert.equal(mixedScopes.status, 400);
  const unknownProject = await fetch(
    `${url}/api/metrics/cost-per-accepted-delivery?projectId=missing-project`,
  );
  assert.equal(unknownProject.status, 404);

  assert.equal(
    cli("cost-metrics", "--project", "fixture-cost-metrics").includes(
      "cost-per-accepted-delivery v1",
    ),
    true,
  );
  const cliText = cli("cost-metrics", "--project", "fixture-cost-metrics");
  assert(cliText.includes("Custo por entrega aceita: $0.105"));
  assert(cliText.includes("projeto fixture-cost-metrics:"));
  assert(cliText.includes("missão cost-mission"));
  assert(cliText.includes(`run ${runIds.a1FallbackAccepted}`));
  assert(!cliText.includes(promptSecret));
  assert(!cliText.includes(errorSecret));
  const cliJson = JSON.parse(
    cli("cost-metrics", "--mission", "cost-mission", "--json"),
  ) as CostPerAcceptedDeliveryMetricsResult;
  assert.equal(cliJson.definition.version, 1);
  assert.deepEqual(cliJson.scope, { kind: "mission", id: "cost-mission" });
  assert.equal(cliJson.summary.costPerAcceptedDeliveryUsd, 0.095);

  const status = await client.get<{
    costMetrics?: CostPerAcceptedDeliveryMetricsResult;
  }>("/api/status");
  assert.equal(status.costMetrics?.definition.id, "cost-per-accepted-delivery");
  assert.equal(status.costMetrics?.definition.version, 1);
  const statusProject = status.costMetrics?.byProject.find(
    (entry) => entry.projectId === "fixture-cost-metrics",
  );
  assert(statusProject);
  assert.equal(statusProject.totalCostUsd, 0.21);
  assert.equal(statusProject.costPerAcceptedDeliveryUsd, 0.105);
  const statusMission = status.costMetrics?.byMission.find(
    (entry) => entry.missionId === "cost-mission",
  );
  assert(statusMission);
  assert.equal(statusMission.totalCostUsd, 0.19);
  assert.equal(statusMission.costPerAcceptedDeliveryUsd, 0.095);
  const statusCli = cli("status");
  assert(
    statusCli.includes(
      "Custo por entrega aceita (cost-per-accepted-delivery v1):",
    ),
  );
  assert(statusCli.includes("custo por entrega aceita="));
  assert(!statusCli.includes(promptSecret));
  const statusCliJson = JSON.parse(cli("status", "--json")) as {
    costMetrics?: CostPerAcceptedDeliveryMetricsResult;
  };
  assert.equal(statusCliJson.costMetrics?.definition.version, 1);
  assert.equal(
    statusCliJson.costMetrics?.byProject.find(
      (entry) => entry.projectId === "fixture-cost-metrics",
    )?.costPerAcceptedDeliveryUsd,
    0.105,
  );
  const costPayload = JSON.stringify(status.costMetrics);
  assert(!costPayload.includes(promptSecret));
  assert(!costPayload.includes(errorSecret));
  // Keep synthetic cost-fixture usage from leaking into later usage and status
  // assertions that treat global usage as belonging to their own scenarios.
  psql(
    `DELETE FROM attempt_usage WHERE project_id IN ('fixture-cost-metrics', 'fixture-cost-metrics-b')`,
  );
}
