import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { RELIABILITY_DEFINITION_CONTENT_V1 } from "@software-factory/core";
import type { CapacityLeasesFacts } from "./pilot-capacity-leases";
import {
  type ClaimOfferView,
  cli,
  client,
  confirmOffer,
  create,
  detail,
  extraRunners,
  models,
  pilotLockPort,
  postStatus,
  rawEvent,
  root,
  type RunDetail,
  type RunnerRow,
  runtimeIn,
  type RunView,
  startWith,
  status,
  wait,
} from "./pilot-harness";
import { verifyFailureReviewFixes } from "./pilot-review-fixes";
import type { RunSuccessFacts } from "./pilot-run-success";
import { readManifest } from "./runtime";

type ReliabilityMetricsView = {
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
    runs: number;
    failures: number;
    functionalRegressions: number;
    infrastructureIncidents: number;
    otherFailures: number;
    byCategory: Record<string, number>;
    byCause: Record<string, number>;
  };
  byRun: Array<Record<string, any>>;
  byProject: Array<Record<string, any>>;
  byMission: Array<Record<string, any>>;
};

type ReliabilitySnapshotView = {
  id: string;
  definition: { id: string; version: number; hash: string };
  scope: { kind: string; id: string | null };
  generatedAt: string;
  inputChecksum: string;
  summary: ReliabilityMetricsView["summary"];
  result: ReliabilityMetricsView;
};

export async function verifyFailureClassification(
  input: Pick<RunSuccessFacts, "report"> &
    Pick<CapacityLeasesFacts, "failureHeartbeat">,
) {
  const { report, failureHeartbeat } = input;
  const reconcileCliStatusJson = JSON.parse(cli("status", "--json")) as {
    reconciliation?: { pending: unknown } | null;
  };
  assert(reconcileCliStatusJson.reconciliation);

  // Real Runner disconnect/restart: the returning Runner reports its
  // manifests, reconciles the interrupted Run from the preserved local
  // manifest without false success or cleanup, then claims new load.
  await client.post("/api/projects", {
    id: "fixture-reconcile-return",
    name: "fixture-reconcile-return",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["reconcile-return-profile"],
      maxConcurrentRuns: 2,
    },
  });
  const reconcileReturnEnv = {
    FACTORY_RUNNER_ID: "reconcile-return",
    FACTORY_RUNNER_NAME: "Reconcile Return",
    FACTORY_RUNNER_PROFILE: "reconcile-return-profile",
    FACTORY_RUNNER_HOST: "reconcile-return-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_WORKSPACE_ROOT: join(root, "runtime-reconcile-return"),
    FACTORY_LOCK_PORT: String(pilotLockPort + 4),
    FACTORY_OPENCODE_TIMEOUT_MS: "15000",
  };
  let reconcileReturnRunner = startWith("runner", reconcileReturnEnv);
  extraRunners.push(reconcileReturnRunner);
  await wait(async () => {
    const entry = (await client.get<RunnerRow[]>("/api/runners")).find(
      (runner) => runner.id === "reconcile-return",
    );
    return entry?.health?.status === "healthy" && !entry.reconciliationRequired;
  });
  const returnRun = await create("RECONCILE-RETURN-CRASH", "explore", 1, {
    projectId: "fixture-reconcile-return",
    prompt: "reconcile-return-secret-prompt",
  });
  const returnRunRoot = runtimeIn(
    join(root, "runtime-reconcile-return"),
    returnRun.id,
  );
  await wait(async () => {
    const manifest = readManifest(returnRunRoot);
    return (
      manifest?.phase === "running" &&
      existsSync(join(returnRunRoot, "worktree")) &&
      existsSync(join(returnRunRoot, "tmp", "1.jsonl"))
    );
  });
  await status(returnRun.id, "running");
  reconcileReturnRunner.kill("SIGKILL");
  await wait(async () => reconcileReturnRunner.signalCode === "SIGKILL");
  assert.equal(readManifest(returnRunRoot)?.phase, "running");
  await wait(async () => {
    const entry = (await client.get<RunnerRow[]>("/api/runners")).find(
      (runner) => runner.id === "reconcile-return",
    );
    return entry?.health?.status === "stale";
  });
  const returnReportsBefore = (
    await client.get<Array<{ type: string }>>(
      "/api/events?runnerId=reconcile-return&type=runner.manifests-reported&limit=100",
    )
  ).length;
  reconcileReturnRunner = startWith("runner", reconcileReturnEnv);
  extraRunners.push(reconcileReturnRunner);
  await wait(async () => {
    const entry = (await client.get<RunnerRow[]>("/api/runners")).find(
      (runner) => runner.id === "reconcile-return",
    );
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired === false &&
      (entry.manifestReports ?? []).some(
        (report) => report.runId === returnRun.id && report.phase === "failed",
      )
    );
  });
  const returnDetail = await detail(returnRun.id);
  assert.equal(returnDetail.run.status, "failed");
  assert(
    returnDetail.run.error?.toLowerCase().includes("no verified delivery"),
  );
  assert.equal(
    returnDetail.events.filter((event) => event.type === "run.succeeded")
      .length,
    0,
  );
  assert.equal(
    returnDetail.events.filter((event) => event.type === "cleanup.completed")
      .length,
    0,
  );
  assert(existsSync(join(returnRunRoot, "worktree")));
  const returnManifest = readManifest(returnRunRoot);
  assert(returnManifest);
  assert.equal(returnManifest.runnerId, "reconcile-return");
  assert.notEqual(returnManifest.outcome?.status, "succeeded");
  assert.notEqual(returnManifest.phase, "cleaned");
  const returnReportEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?runnerId=reconcile-return&limit=100");
  assert(
    returnReportEvents.filter(
      (event) => event.type === "runner.manifests-reported",
    ).length >= Math.max(1, returnReportsBefore),
  );
  assert(
    returnReportEvents.some(
      (event) =>
        event.type === "reconciliation.completed" &&
        event.data.trigger === "runner-report",
    ),
  );
  assert(
    !JSON.stringify(returnReportEvents).includes(
      "reconcile-return-secret-prompt",
    ),
  );
  const afterReturnRun = await create("AFTER-RETURN", "explore", 1, {
    projectId: "fixture-reconcile-return",
  });
  await status(afterReturnRun.id, "succeeded");
  const afterReturnDetail = await detail(afterReturnRun.id);
  assert.equal(afterReturnDetail.run.assignedRunner, "reconcile-return");

  // Failure classification: deterministic evidence from the Run period
  // separates environment failures from functional regressions. Agent text is
  // never sufficient evidence; environment failures do not increment
  // functional regressions and carry retry/fallback guidance by cause.
  await client.post("/api/projects", {
    id: "fixture-failure",
    name: "fixture-failure",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["failure-profile"],
      maxConcurrentRuns: 4,
    },
  });
  await client.post("/api/missions", {
    id: "failure-mission",
    projectId: "fixture-failure",
    name: "Failure Mission",
    scope: { ticketRef: "Intra-Coder/IntraCode#49" },
  });
  await client.post("/api/runners", {
    id: "failure-runner",
    name: "Failure Runner",
    kind: "temporary",
    profile: "failure-profile",
    host: "failure-host",
    workspaceRoot: "/tmp/controlled-failure-runner",
    capabilities: { tasks: ["explore", "implement"] },
    measurementLimits: [],
    margins: {},
  });
  await client.post(
    "/api/runners/heartbeat",
    failureHeartbeat({ cpuUsagePercent: 10 }),
  );
  const failureStatusBefore = await client.get<{
    failureMetrics: {
      total: number;
      environmentFailures: number;
      functionalRegressions: number;
      byCategory: Record<string, number>;
    };
  }>("/api/status");
  const failureBaseline = failureStatusBefore.failureMetrics;
  assert(failureBaseline);
  for (const category of [
    "environment",
    "quota",
    "harness",
    "authorization",
    "functional",
  ])
    assert.equal(typeof failureBaseline.byCategory[category], "number");
  const taxonomyResponse = await client.get<{
    version: number;
    causes: Array<{
      cause: string;
      dimensions: string[];
      restrictions: string[];
      fallbackAllowed: boolean;
    }>;
  }>("/api/fallback-taxonomy");
  assert.equal(taxonomyResponse.version, 1);
  assert.deepEqual(
    taxonomyResponse.causes.map((entry) => entry.cause),
    [
      "quota-exhausted",
      "model-unavailable",
      "temporary-limit",
      "api-failure",
      "runner-saturation",
      "harness-failure",
      "insufficient-context",
      "inadequate-result",
      "invalid-authorization",
    ],
  );
  const expectedRestrictions = [
    "policy",
    "quality",
    "permissions",
    "privacy",
    "budget",
  ];
  for (const entry of taxonomyResponse.causes) {
    assert.deepEqual(entry.restrictions, expectedRestrictions);
    if (entry.cause === "invalid-authorization") {
      assert.deepEqual(entry.dimensions, []);
      assert.equal(entry.fallbackAllowed, false);
    } else {
      assert(entry.dimensions.length > 0);
      assert.equal(entry.fallbackAllowed, true);
    }
  }
  const taxonomyCliJson = JSON.parse(cli("fallback", "taxonomy", "--json")) as {
    version: number;
    causes: Array<{ cause: string }>;
  };
  assert.equal(taxonomyCliJson.version, 1);
  assert.equal(taxonomyCliJson.causes.length, 9);
  const taxonomyCliText = cli("fallback", "taxonomy");
  assert(taxonomyCliText.includes("v1"));
  assert(taxonomyCliText.includes("invalid-authorization"));
  assert(taxonomyCliText.includes("policy,quality,permissions,privacy,budget"));
  const environmentBefore = failureBaseline.environmentFailures;
  const functionalBefore = failureBaseline.functionalRegressions;
  const claimFailureRun = async (
    ticket: string,
    options: { missionId?: string; cpuUsagePercent?: number } = {},
  ) => {
    const run = await create(ticket, "explore", 1, {
      projectId: "fixture-failure",
      prompt: `${ticket}-secret-prompt`,
      ...(options.missionId ? { missionId: options.missionId } : {}),
    });
    // A signal lasts four seconds, less than a slow machine may take to get here.
    await client.post(
      "/api/runners/heartbeat",
      failureHeartbeat({ cpuUsagePercent: options.cpuUsagePercent ?? 10 }),
    );
    const offer = await client.post<ClaimOfferView | null>("/api/runs/claim", {
      runnerId: "failure-runner",
    });
    assert(offer);
    assert.equal(offer.run.id, run.id);
    const confirmed = await confirmOffer("failure-runner", offer.offer.id);
    assert.equal(confirmed.run.status, "running");
    const fencingToken = confirmed.run.fencingToken;
    assert(fencingToken);
    return { run, fencingToken };
  };
  const failRun = (
    runId: string,
    fencingToken: number,
    error: string,
    result: Record<string, unknown>,
  ) =>
    client.post<RunView>(`/api/runs/${runId}/status`, {
      runnerId: "failure-runner",
      status: "failed",
      error,
      result,
      fencingToken,
    });

  const reliabilityBaseline = await client.get<ReliabilityMetricsView>(
    "/api/metrics?definitionId=reliability&projectId=fixture-failure",
  );
  assert.equal(reliabilityBaseline.definition.id, "reliability");
  assert.equal(reliabilityBaseline.definition.version, 1);
  assert.equal(reliabilityBaseline.definition.hash.length, 64);
  assert.deepEqual(reliabilityBaseline.scope, {
    kind: "project",
    id: "fixture-failure",
  });

  // Environment: real capacity stage pressure in the Run period wins over
  // agent text claiming a functional test regression.
  const environmentFailureRun = await claimFailureRun("FAILURE-PRESSURE", {
    cpuUsagePercent: 90,
    missionId: "failure-mission",
  });
  await failRun(
    environmentFailureRun.run.id,
    environmentFailureRun.fencingToken,
    "functional regression: assertion failed in agent output",
    {
      error: "assertion failed; CPU pressure and quota claimed by agent",
      agentText: "out of memory; network reset",
      reason: "agent-claimed-functional",
    },
  );
  const environmentFailureDetail = await detail(environmentFailureRun.run.id);
  assert.equal(environmentFailureDetail.run.status, "failed");
  const environmentFailure =
    environmentFailureDetail.failure ??
    environmentFailureDetail.run.failure ??
    (environmentFailureDetail.run.result as Record<string, any>)?.failure;
  assert(environmentFailure);
  assert.equal(environmentFailure.category, "environment");
  assert.equal(environmentFailure.cause, "resource-pressure");
  assert.equal(environmentFailure.functionalRegression, false);
  assert.equal(environmentFailure.retryable, true);
  assert.equal(environmentFailure.fallback?.dimension, "runner");
  assert.equal(environmentFailure.fallbackTaxonomy?.cause, "runner-saturation");
  assert.equal(environmentFailure.fallbackTaxonomy?.taxonomyVersion, 1);
  assert.deepEqual(environmentFailure.fallbackTaxonomy?.allowedDimensions, [
    "runner",
  ]);
  assert.deepEqual(
    environmentFailure.fallbackTaxonomy?.restrictions,
    expectedRestrictions,
  );
  assert(
    environmentFailure.fallbackTaxonomy?.evidence?.some(
      (entry: Record<string, unknown>) =>
        entry.source === "capacity-stage" &&
        entry.code === "resource-pressure" &&
        entry.state === "pressure",
    ),
  );
  assert(
    environmentFailure.evidence.some(
      (entry: Record<string, unknown>) =>
        entry.type === "capacity-stage" && entry.value === "pressure",
    ),
  );
  assert(!JSON.stringify(environmentFailure).includes("assertion failed"));
  assert(
    !JSON.stringify(environmentFailure).includes("agent-claimed-functional"),
  );
  assert(
    !JSON.stringify(environmentFailureDetail.events).includes(
      "FAILURE-PRESSURE-secret-prompt",
    ),
  );
  assert(
    environmentFailureDetail.events.some(
      (event) =>
        event.type === "run.failure-classified" &&
        (event.data as Record<string, any>).classification?.category ===
          "environment",
    ),
  );
  const afterEnvironmentFailure = await client.get<{
    failureMetrics: {
      environmentFailures: number;
      functionalRegressions: number;
    };
  }>("/api/status");
  assert.equal(
    afterEnvironmentFailure.failureMetrics.environmentFailures,
    environmentBefore + 1,
  );
  assert.equal(
    afterEnvironmentFailure.failureMetrics.functionalRegressions,
    functionalBefore,
  );
  const afterEnvironmentReliability = await client.get<ReliabilityMetricsView>(
    "/api/metrics?definitionId=reliability&projectId=fixture-failure",
  );
  assert.equal(afterEnvironmentReliability.definition.version, 1);
  assert.equal(
    afterEnvironmentReliability.summary.functionalRegressions,
    reliabilityBaseline.summary.functionalRegressions,
  );
  assert.equal(
    afterEnvironmentReliability.summary.infrastructureIncidents,
    reliabilityBaseline.summary.infrastructureIncidents + 1,
  );
  assert.equal(
    afterEnvironmentReliability.summary.failures,
    reliabilityBaseline.summary.failures + 1,
  );
  assert.equal(
    afterEnvironmentReliability.summary.otherFailures,
    reliabilityBaseline.summary.otherFailures,
  );
  const environmentRunReliability = afterEnvironmentReliability.byRun.find(
    (entry) => entry.runId === environmentFailureRun.run.id,
  );
  assert(environmentRunReliability);
  assert.equal(environmentRunReliability.failureCategory, "environment");
  assert.equal(environmentRunReliability.failureCause, "resource-pressure");
  assert.equal(environmentRunReliability.functionalRegressions, 0);
  assert.equal(environmentRunReliability.infrastructureIncidents, 1);
  const missionAfterEnvironment = await client.get<ReliabilityMetricsView>(
    "/api/metrics?definitionId=reliability&missionId=failure-mission",
  );
  assert.equal(missionAfterEnvironment.summary.functionalRegressions, 0);
  assert.equal(missionAfterEnvironment.summary.infrastructureIncidents, 1);
  assert.equal(missionAfterEnvironment.summary.failures, 1);
  assert.equal(missionAfterEnvironment.byRun.length, 1);
  assert(
    !JSON.stringify(afterEnvironmentReliability).includes(
      "FAILURE-PRESSURE-secret-prompt",
    ),
  );
  assert(
    !JSON.stringify(afterEnvironmentReliability).includes("assertion failed"),
  );

  // Functional: agent text claiming environment failures is ignored when no
  // deterministic evidence exists; this is the only case that increments
  // functional regressions.
  const functionalFailureRun = await claimFailureRun("FAILURE-FUNCTIONAL", {
    missionId: "failure-mission",
  });
  await failRun(
    functionalFailureRun.run.id,
    functionalFailureRun.fencingToken,
    "CPU pressure and network timeout reported by agent",
    {
      error: "out of memory; memory pressure; quota exceeded; harness down",
      agentText: "assertion failed: functional regression",
      reason: "agent text only",
    },
  );
  const functionalFailureDetail = await detail(functionalFailureRun.run.id);
  assert.equal(functionalFailureDetail.run.status, "failed");
  const functionalFailure =
    functionalFailureDetail.failure ??
    functionalFailureDetail.run.failure ??
    (functionalFailureDetail.run.result as Record<string, any>)?.failure;
  assert(functionalFailure);
  assert.equal(functionalFailure.category, "functional");
  assert.equal(functionalFailure.functionalRegression, true);
  assert.equal(functionalFailure.retryable, false);
  assert.equal(functionalFailure.fallback, null);
  assert.equal(functionalFailure.fallbackTaxonomy?.cause, "inadequate-result");
  assert.deepEqual(functionalFailure.fallbackTaxonomy?.allowedDimensions, [
    "effort",
    "model",
  ]);
  assert(!JSON.stringify(functionalFailure).includes("out of memory"));
  assert(
    !JSON.stringify(functionalFailure).includes(
      "assertion failed: functional regression",
    ),
  );
  const afterFunctionalFailure = await client.get<{
    failureMetrics: {
      environmentFailures: number;
      functionalRegressions: number;
    };
  }>("/api/status");
  assert.equal(
    afterFunctionalFailure.failureMetrics.environmentFailures,
    environmentBefore + 1,
  );
  assert.equal(
    afterFunctionalFailure.failureMetrics.functionalRegressions,
    functionalBefore + 1,
  );
  const afterFunctionalReliability = await client.get<ReliabilityMetricsView>(
    "/api/metrics?definitionId=reliability&projectId=fixture-failure",
  );
  // Infrastructure incidents never distort the functional regression count:
  // one environment failure plus one functional failure yields one of each.
  assert.equal(
    afterFunctionalReliability.summary.functionalRegressions,
    reliabilityBaseline.summary.functionalRegressions + 1,
  );
  assert.equal(
    afterFunctionalReliability.summary.infrastructureIncidents,
    reliabilityBaseline.summary.infrastructureIncidents + 1,
  );
  assert.equal(
    afterFunctionalReliability.summary.failures,
    reliabilityBaseline.summary.failures + 2,
  );
  assert.equal(
    afterFunctionalReliability.summary.otherFailures,
    reliabilityBaseline.summary.otherFailures,
  );
  const functionalRunReliability = afterFunctionalReliability.byRun.find(
    (entry) => entry.runId === functionalFailureRun.run.id,
  );
  assert(functionalRunReliability);
  assert.equal(functionalRunReliability.failureCategory, "functional");
  assert.equal(functionalRunReliability.failureCause, "verification");
  assert.equal(functionalRunReliability.functionalRegressions, 1);
  assert.equal(functionalRunReliability.infrastructureIncidents, 0);
  const missionAfterFunctional = await client.get<ReliabilityMetricsView>(
    "/api/metrics?definitionId=reliability&missionId=failure-mission",
  );
  assert.equal(missionAfterFunctional.summary.functionalRegressions, 1);
  assert.equal(missionAfterFunctional.summary.infrastructureIncidents, 1);
  assert.equal(missionAfterFunctional.summary.failures, 2);
  assert.equal(missionAfterFunctional.summary.otherFailures, 0);
  const missionEnvRow = missionAfterFunctional.byRun.find(
    (entry) => entry.runId === environmentFailureRun.run.id,
  );
  const missionFunctionalRow = missionAfterFunctional.byRun.find(
    (entry) => entry.runId === functionalFailureRun.run.id,
  );
  assert(missionEnvRow);
  assert(missionFunctionalRow);
  assert.equal(missionEnvRow.functionalRegressions, 0);
  assert.equal(missionEnvRow.infrastructureIncidents, 1);
  assert.equal(missionFunctionalRow.functionalRegressions, 1);
  assert.equal(missionFunctionalRow.infrastructureIncidents, 0);

  // Quota, harness and authorization are deterministic structured causes and
  // stay out of functional regressions.
  const quotaFailureRun = await claimFailureRun("FAILURE-QUOTA");
  assert.equal(
    (
      await rawEvent(
        quotaFailureRun.run.id,
        "failure-runner",
        quotaFailureRun.fencingToken,
        "model.failed",
        { model: models[0], reason: "quota" },
      )
    ).status,
    201,
  );
  await failRun(
    quotaFailureRun.run.id,
    quotaFailureRun.fencingToken,
    "quota exhausted",
    {},
  );
  const quotaFailure = (
    (await detail(quotaFailureRun.run.id)).run.result as Record<string, any>
  )?.failure;
  assert.equal(quotaFailure?.category, "quota");
  assert.equal(quotaFailure?.cause, "quota");
  assert.equal(quotaFailure?.functionalRegression, false);
  assert.equal(quotaFailure?.fallback?.dimension, "provider");
  assert.equal(quotaFailure?.fallbackTaxonomy?.cause, "quota-exhausted");
  assert.equal(quotaFailure?.fallbackTaxonomy?.taxonomyVersion, 1);
  assert.deepEqual(quotaFailure?.fallbackTaxonomy?.allowedDimensions, [
    "provider",
    "model",
  ]);

  const harnessFailureRun = await claimFailureRun("FAILURE-HARNESS");
  assert.equal(
    (
      await rawEvent(
        harnessFailureRun.run.id,
        "failure-runner",
        harnessFailureRun.fencingToken,
        "model.failed",
        { model: models[0], reason: "harness" },
      )
    ).status,
    201,
  );
  await failRun(
    harnessFailureRun.run.id,
    harnessFailureRun.fencingToken,
    "harness failed",
    {},
  );
  const harnessFailure = (
    (await detail(harnessFailureRun.run.id)).run.result as Record<string, any>
  )?.failure;
  assert.equal(harnessFailure?.category, "harness");
  assert.equal(harnessFailure?.cause, "harness");
  assert.equal(harnessFailure?.functionalRegression, false);
  assert.equal(harnessFailure?.fallback?.dimension, "model");
  assert.equal(harnessFailure?.fallbackTaxonomy?.cause, "harness-failure");
  assert.equal(harnessFailure?.fallbackTaxonomy?.taxonomyVersion, 1);
  assert.deepEqual(harnessFailure?.fallbackTaxonomy?.allowedDimensions, [
    "model",
    "harness",
  ]);

  const authorizationFailureRun = await claimFailureRun(
    "FAILURE-AUTHORIZATION",
  );
  assert.equal(
    (
      await rawEvent(
        authorizationFailureRun.run.id,
        "failure-runner",
        authorizationFailureRun.fencingToken,
        "model.failed",
        { model: models[0], reason: "authorization" },
      )
    ).status,
    201,
  );
  await failRun(
    authorizationFailureRun.run.id,
    authorizationFailureRun.fencingToken,
    "not authorized",
    {},
  );
  const authorizationFailure = (
    (await detail(authorizationFailureRun.run.id)).run.result as Record<
      string,
      any
    >
  )?.failure;
  assert.equal(authorizationFailure?.category, "authorization");
  assert.equal(authorizationFailure?.cause, "authorization");
  assert.equal(authorizationFailure?.functionalRegression, false);
  assert.equal(authorizationFailure?.retryable, false);
  assert.equal(authorizationFailure?.fallback, null);
  assert.equal(
    authorizationFailure?.fallbackTaxonomy?.cause,
    "invalid-authorization",
  );
  assert.equal(authorizationFailure?.fallbackTaxonomy?.taxonomyVersion, 1);
  assert.equal(authorizationFailure?.fallbackTaxonomy?.fallbackAllowed, false);
  assert.deepEqual(
    authorizationFailure?.fallbackTaxonomy?.allowedDimensions,
    [],
  );
  const authorizationClassifiedEvent = (
    await detail(authorizationFailureRun.run.id)
  ).events.find((event) => event.type === "run.failure-classified");
  assert.equal(
    authorizationClassifiedEvent?.data?.fallbackCause,
    "invalid-authorization",
  );
  assert.equal(authorizationClassifiedEvent?.data?.taxonomyVersion, 1);
  assert.equal(authorizationClassifiedEvent?.data?.fallbackAllowed, false);
  assert.deepEqual(authorizationClassifiedEvent?.data?.allowedDimensions, []);
  assert(
    typeof authorizationClassifiedEvent?.data?.evidenceSummary === "string",
  );
  assert(Array.isArray(authorizationClassifiedEvent?.data?.fallbackEvidence));

  const failureMetricsAfter = await client.get<{
    failureMetrics: {
      environmentFailures: number;
      functionalRegressions: number;
    };
  }>("/api/status");
  assert.equal(
    failureMetricsAfter.failureMetrics.environmentFailures,
    environmentBefore + 1,
  );
  assert.equal(
    failureMetricsAfter.failureMetrics.functionalRegressions,
    functionalBefore + 1,
  );

  // API and CLI expose the classification and the separated metrics.
  const cliEnvironmentFailure = cli(
    "run",
    "show",
    environmentFailureRun.run.id,
  );
  assert(cliEnvironmentFailure.includes("environment"));
  assert(cliEnvironmentFailure.includes("resource-pressure"));
  assert(cliEnvironmentFailure.includes("sem regressão funcional"));
  const cliEnvironmentFailureJson = JSON.parse(
    cli("run", "show", environmentFailureRun.run.id, "--json"),
  ) as RunDetail;
  assert.equal(cliEnvironmentFailureJson.failure?.category, "environment");
  assert.equal(
    (cliEnvironmentFailureJson.run.result as Record<string, any>)?.failure
      ?.category,
    "environment",
  );
  const cliFunctionalFailure = cli("run", "show", functionalFailureRun.run.id);
  assert(cliFunctionalFailure.includes("functional"));
  assert(cliFunctionalFailure.includes("regressão funcional"));
  const cliFailureStatus = cli("status");
  assert(cliFailureStatus.includes("Falhas:"));
  assert(cliFailureStatus.includes("regressões funcionais"));
  const cliFailureStatusJson = JSON.parse(cli("status", "--json")) as {
    failureMetrics: {
      environmentFailures: number;
      functionalRegressions: number;
    };
  };
  assert.equal(
    cliFailureStatusJson.failureMetrics.environmentFailures,
    environmentBefore + 1,
  );
  assert.equal(
    cliFailureStatusJson.failureMetrics.functionalRegressions,
    functionalBefore + 1,
  );

  // Versioned reliability metrics separate regressions from infrastructure
  // incidents, aggregate by Run/project/Mission, expose the definition
  // version and remain immutable in snapshots.
  const afterAllReliability = await client.get<ReliabilityMetricsView>(
    "/api/metrics?definitionId=reliability&projectId=fixture-failure",
  );
  assert.equal(afterAllReliability.definition.version, 1);
  assert.equal(
    afterAllReliability.summary.functionalRegressions,
    reliabilityBaseline.summary.functionalRegressions + 1,
  );
  assert.equal(
    afterAllReliability.summary.infrastructureIncidents,
    reliabilityBaseline.summary.infrastructureIncidents + 1,
  );
  assert.equal(
    afterAllReliability.summary.failures,
    reliabilityBaseline.summary.failures + 5,
  );
  assert.equal(
    afterAllReliability.summary.otherFailures,
    reliabilityBaseline.summary.otherFailures + 3,
  );
  for (const category of ["quota", "harness", "authorization"]) {
    assert.equal(
      afterAllReliability.summary.byCategory[category],
      (reliabilityBaseline.summary.byCategory[category] ?? 0) + 1,
    );
  }
  const reliabilitySnapshotV1 = await client.post<ReliabilitySnapshotView>(
    "/api/metrics/snapshots",
    { projectId: "fixture-failure", definitionId: "reliability" },
  );
  assert.equal(reliabilitySnapshotV1.definition.id, "reliability");
  assert.equal(reliabilitySnapshotV1.definition.version, 1);
  assert.equal(
    reliabilitySnapshotV1.definition.hash,
    reliabilityBaseline.definition.hash,
  );
  assert.deepEqual(reliabilitySnapshotV1.summary, afterAllReliability.summary);
  assert.deepEqual(
    reliabilitySnapshotV1.result.summary,
    afterAllReliability.summary,
  );

  const reliabilityV2Content = {
    ...RELIABILITY_DEFINITION_CONTENT_V1,
    title: "Métricas de regressões e incidentes de infraestrutura (v2)",
    parameters: {
      ...RELIABILITY_DEFINITION_CONTENT_V1.parameters,
      infrastructureCategories: ["environment", "harness"],
    },
  };
  const reliabilityV2 = await client.post<Record<string, any>>(
    "/api/metric-definitions",
    reliabilityV2Content,
  );
  assert.equal(reliabilityV2.id, "reliability");
  assert.equal(reliabilityV2.version, 2);
  assert.notEqual(reliabilityV2.hash, reliabilityBaseline.definition.hash);

  const reliabilityLatest = await client.get<ReliabilityMetricsView>(
    "/api/metrics?definitionId=reliability&projectId=fixture-failure",
  );
  assert.equal(reliabilityLatest.definition.version, 2);
  assert.equal(
    reliabilityLatest.summary.functionalRegressions,
    afterAllReliability.summary.functionalRegressions,
  );
  // The v2 definition counts harness failures as infrastructure incidents;
  // functional regressions remain unchanged.
  assert.equal(
    reliabilityLatest.summary.infrastructureIncidents,
    afterAllReliability.summary.infrastructureIncidents + 1,
  );
  assert.equal(
    reliabilityLatest.summary.otherFailures,
    afterAllReliability.summary.otherFailures - 1,
  );
  const reliabilityPinned = await client.get<ReliabilityMetricsView>(
    "/api/metrics?definitionId=reliability&projectId=fixture-failure&definitionVersion=1",
  );
  assert.equal(reliabilityPinned.definition.version, 1);
  assert.equal(
    reliabilityPinned.definition.hash,
    reliabilityBaseline.definition.hash,
  );
  assert.deepEqual(reliabilityPinned.summary, afterAllReliability.summary);

  const reliabilitySnapshotV2 = await client.post<ReliabilitySnapshotView>(
    "/api/metrics/snapshots",
    { projectId: "fixture-failure", definitionId: "reliability" },
  );
  assert.equal(reliabilitySnapshotV2.definition.version, 2);
  assert.equal(reliabilitySnapshotV2.definition.hash, reliabilityV2.hash);
  const reliabilitySnapshots = await client.get<ReliabilitySnapshotView[]>(
    "/api/metrics/snapshots?definitionId=reliability&projectId=fixture-failure",
  );
  assert.equal(reliabilitySnapshots.length, 2);
  const storedReliabilityV1 = reliabilitySnapshots.find(
    (entry) => entry.id === reliabilitySnapshotV1.id,
  );
  assert(storedReliabilityV1);
  assert.equal(storedReliabilityV1.definition.version, 1);
  assert.equal(
    storedReliabilityV1.definition.hash,
    reliabilityBaseline.definition.hash,
  );
  assert.deepEqual(storedReliabilityV1.summary, reliabilitySnapshotV1.summary);

  const reliabilityCliText = cli(
    "reliability-metrics",
    "--project",
    "fixture-failure",
  );
  assert(reliabilityCliText.includes("reliability v2"));
  assert(reliabilityCliText.includes("Regressões funcionais: 1"));
  assert(reliabilityCliText.includes("Incidentes de infraestrutura: 2"));
  assert(
    reliabilityCliText.includes(
      "projeto fixture-failure: regressões funcionais=1 · incidentes de infraestrutura=2",
    ),
  );
  assert(reliabilityCliText.includes(`run ${environmentFailureRun.run.id} [`));
  assert(!reliabilityCliText.includes("FAILURE-PRESSURE-secret-prompt"));
  assert(!reliabilityCliText.includes("assertion failed"));
  const reliabilityCliV1 = cli(
    "metrics",
    "--definition",
    "reliability",
    "--project",
    "fixture-failure",
    "--definition-version",
    "1",
  );
  assert(reliabilityCliV1.includes("reliability v1"));
  assert(reliabilityCliV1.includes("Regressões funcionais: 1"));
  assert(reliabilityCliV1.includes("Incidentes de infraestrutura: 1"));
  const reliabilityCliJson = JSON.parse(
    cli("reliability-metrics", "--mission", "failure-mission", "--json"),
  ) as ReliabilityMetricsView;
  assert.equal(reliabilityCliJson.definition.id, "reliability");
  assert.equal(reliabilityCliJson.definition.version, 2);
  assert.deepEqual(reliabilityCliJson.scope, {
    kind: "mission",
    id: "failure-mission",
  });
  assert.equal(reliabilityCliJson.summary.functionalRegressions, 1);
  assert.equal(reliabilityCliJson.summary.infrastructureIncidents, 1);
  assert.equal(reliabilityCliJson.summary.failures, 2);

  const statusWithReliability = await client.get<{
    reliabilityMetrics?: ReliabilityMetricsView;
  }>("/api/status");
  assert.equal(
    statusWithReliability.reliabilityMetrics?.definition.id,
    "reliability",
  );
  assert.equal(statusWithReliability.reliabilityMetrics?.definition.version, 2);
  const reliabilityStatusCli = cli("status");
  assert(
    reliabilityStatusCli.includes(
      "Métricas de regressões e incidentes de infraestrutura (reliability v2):",
    ),
  );
  const reliabilityStatusCliJson = JSON.parse(cli("status", "--json")) as {
    reliabilityMetrics?: ReliabilityMetricsView;
  };
  assert.equal(
    reliabilityStatusCliJson.reliabilityMetrics?.definition.version,
    2,
  );

  const reliabilityPayload = JSON.stringify(reliabilityLatest);
  assert(!reliabilityPayload.includes("FAILURE-PRESSURE-secret-prompt"));
  assert(!reliabilityPayload.includes("assertion failed"));

  await client.post("/api/runners/heartbeat", {
    ...failureHeartbeat({ cpuUsagePercent: 10 }),
    reconciled: true,
  });
  await verifyFailureReviewFixes({
    client,
    postStatus,
    detail,
    create,
    claimFailureRun,
    failRun,
  });
}
