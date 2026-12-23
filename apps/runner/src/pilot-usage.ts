import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SelectionDecision } from "@software-factory/core";

export interface UsagePilotRunView {
  id: string;
  status?: string;
  error?: string | null;
  missionId?: string | null;
  result?: Record<string, any> | null;
  selectionDecision?: SelectionDecision | null;
  [key: string]: any;
}

export interface UsagePilotRunDetail {
  run: UsagePilotRunView;
  selectionDecision?: SelectionDecision | null;
  events: Array<{ type: string; data: Record<string, any> }>;
  usage?: Array<Record<string, any>>;
  usageSummary?: Record<string, any>;
  [key: string]: any;
}

export interface UsagePilotContext {
  root: string;
  url: string;
  lockPort: number;
  models: string[];
  client: {
    get<T>(path: string): Promise<T>;
    post<T>(path: string, body: unknown): Promise<T>;
  };
  cli: (command: string, ...rest: string[]) => string;
  psqlValue: (statement: string) => string;
  sqlLiteral: (value: string) => string;
  wait: (check: () => Promise<boolean>) => Promise<void>;
  start: (name: string, overrides: Record<string, string>) => any;
  extraRunners: any[];
  detail: (id: string) => Promise<UsagePilotRunDetail>;
  createdDatabases: string[];
  defaultRunDatabaseName: (runId: string) => string;
}

export async function runUsagePilot(ctx: UsagePilotContext): Promise<void> {
  const {
    root,
    lockPort,
    models,
    client,
    cli,
    psqlValue,
    sqlLiteral,
    wait,
    start,
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  } = ctx;
  const opencodeLog = join(root, "opencode.log");
  const opencodeRunsFor = (runId: string) =>
    existsSync(opencodeLog)
      ? readFileSync(opencodeLog, "utf8")
          .split("\n")
          .filter((line) => line.includes(`sf-${runId}`)).length
      : 0;

  const waitTerminal = async (
    runId: string,
    timeoutAttempts = 250,
  ): Promise<UsagePilotRunDetail> => {
    for (let attempt = 0; attempt < timeoutAttempts; attempt += 1) {
      const current = await detail(runId);
      if (
        ["succeeded", "failed", "blocked", "cancelled", "expired"].includes(
          current.run.status ?? "",
        )
      ) {
        return current;
      }
      await Bun.sleep(100);
    }
    const current = await detail(runId);
    throw new Error(
      `usage pilot run ${runId} did not finish: ${JSON.stringify(current.run)} events=${JSON.stringify(current.events)}`,
    );
  };

  const createRun = async (
    projectId: string,
    ticketRef: string,
    prompt: string,
    extra: { missionId?: string } = {},
  ) => {
    const created = await client.post<UsagePilotRunView>("/api/runs", {
      projectId,
      task: "explore",
      ticketRef,
      prompt,
      requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
      ...(extra.missionId ? { missionId: extra.missionId } : {}),
    });
    createdDatabases.push(defaultRunDatabaseName(created.id));
    return created;
  };

  await client.post("/api/projects", {
    id: "fixture-usage",
    name: "fixture-usage",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: [`${models[0]}#low`, `${models[1]}#low`],
      allowedRunnerProfiles: ["usage-runner-profile"],
      maxConcurrentRuns: 4,
      maxAttempts: 2,
      maxAttemptCostUsd: 0.5,
    },
  });
  const missionCli = JSON.parse(
    cli(
      "mission",
      "create",
      "--id",
      "usage-mission",
      "--name",
      "Usage Mission",
      "--project",
      "fixture-usage",
      "--json",
    ),
  ) as { id: string };
  assert.equal(missionCli.id, "usage-mission");
  await client.post("/api/budgets", {
    scope: "project",
    scopeId: "fixture-usage",
    limitUsd: 1,
  });
  await client.post("/api/budgets", {
    scope: "mission",
    scopeId: "usage-mission",
    limitUsd: 2,
  });

  const usageMetricsBin = join(root, "usage-metrics-bin");
  mkdirSync(usageMetricsBin, { recursive: true });
  writeFileSync(
    join(usageMetricsBin, "memory_pressure"),
    "#!/bin/sh\necho 'System-wide memory free percentage: 75%'\n",
    { mode: 0o755 },
  );
  const usageRunner = start("runner", {
    FACTORY_RUNNER_ID: "usage-runner",
    FACTORY_RUNNER_NAME: "Usage Runner",
    FACTORY_RUNNER_PROFILE: "usage-runner-profile",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_HOST: "usage-pilot-host",
    FACTORY_RUNNER_WORKSPACE_ROOT: join(root, "runtime-usage"),
    FACTORY_LOCK_PORT: String(lockPort),
    FACTORY_RECONCILE_MS: "600000",
    FACTORY_OPENCODE_TIMEOUT_MS: "10000",
    FACTORY_RUNNER_MARGINS: JSON.stringify({
      maxConcurrentRuns: 4,
      minFreeDiskMb: 0,
      minFreeMemoryMb: 0,
      diskReserveMb: 0,
      memoryReserveMb: 0,
      maxLoadPerCpu: 1000,
    }),
    PATH: `${root}:${usageMetricsBin}:${process.env.PATH ?? ""}`,
  });
  extraRunners.push(usageRunner);
  await wait(async () => {
    const runners = await client.get<
      Array<{
        id: string;
        health?: { status?: string };
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const entry = runners.find((runner) => runner.id === "usage-runner");
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired !== true
    );
  });

  // Scenario A: fixture Harness reports cost/tokens per attempt across a
  // fallback. The reservation is reconciled to real consumption, sums are
  // exposed per attempt/Run/project/Mission, and events carry no secrets.
  const secretPrompt = "usage-prompt-secret-456";
  const run = await createRun(
    "fixture-usage",
    "USAGE-FALLBACK",
    `USAGE-FALLBACK ${secretPrompt}`,
    { missionId: "usage-mission" },
  );
  const finished = await waitTerminal(run.id);
  assert.equal(finished.run.status, "succeeded", JSON.stringify(finished));
  const usage = finished.usage ?? [];
  assert.equal(usage.length, 2);
  const first = usage[0]!;
  const second = usage[1]!;
  assert.equal(first.attempt, 1);
  assert.equal(first.spec, `${models[0]}#low`);
  assert.equal(first.outcome, "failed");
  assert.equal(first.failureCause, "model-unavailable");
  assert.equal(first.projectId, "fixture-usage");
  assert.equal(first.missionId, "usage-mission");
  assert.equal(first.costUsd, 0.03);
  assert(first.durationMs > 0);
  assert.deepEqual(first.tokens, {
    input: 100,
    output: 20,
    reasoning: 5,
    cacheRead: 10,
    cacheWrite: 2,
    total: 137,
  });
  assert.equal(second.attempt, 2);
  assert.equal(second.spec, `${models[1]}#low`);
  assert.equal(second.outcome, "succeeded");
  assert.equal(second.costUsd, 0.07);
  assert.deepEqual(second.tokens, {
    input: 300,
    output: 60,
    reasoning: 10,
    cacheRead: 20,
    cacheWrite: 4,
    total: 394,
  });
  assert(finished.usageSummary);
  assert.equal(finished.usageSummary.attempts, 2);
  assert.equal(finished.usageSummary.succeeded, 1);
  assert.equal(finished.usageSummary.failed, 1);
  assert.equal(finished.usageSummary.blocked, 0);
  assert.equal(finished.usageSummary.cancelled, 0);
  assert.equal(finished.usageSummary.costUsd, 0.1);
  assert(finished.usageSummary.durationMs > 0);
  assert.deepEqual(finished.usageSummary.tokens, {
    input: 400,
    output: 80,
    reasoning: 15,
    cacheRead: 30,
    cacheWrite: 6,
    total: 531,
  });
  assert.equal(typeof finished.usageSummary.firstReportedAt, "string");
  assert.equal(typeof finished.usageSummary.lastReportedAt, "string");
  assert(
    finished.events.filter((event) => event.type === "usage.recorded")
      .length === 2,
  );
  assert(
    finished.events.filter((event) => event.type === "budget.reconciled")
      .length === 2,
  );
  assert(
    finished.events.some(
      (event) =>
        event.type === "model.failed" &&
        event.data.fallbackCause === "model-unavailable",
    ),
  );
  assert(!JSON.stringify(finished.events).includes(secretPrompt));

  const runUsageApi = await client.get<{
    records: Array<Record<string, any>>;
    summary: Record<string, any>;
    aggregates: {
      overall: Record<string, any>;
      byRun: Array<Record<string, any>>;
      byProject: Array<Record<string, any>>;
      byMission: Array<Record<string, any>>;
    };
  }>(`/api/usage?runId=${run.id}`);
  assert.equal(runUsageApi.records.length, 2);
  assert.equal(runUsageApi.summary.costUsd, 0.1);
  assert.equal(runUsageApi.aggregates.overall.costUsd, 0.1);
  assert.equal(runUsageApi.aggregates.byRun.length, 1);
  assert.equal(runUsageApi.aggregates.byRun[0]!.runId, run.id);
  assert.equal(runUsageApi.aggregates.byRun[0]!.costUsd, 0.1);
  assert.equal(runUsageApi.aggregates.byRun[0]!.attempts, 2);
  assert.equal(runUsageApi.aggregates.byRun[0]!.succeeded, 1);
  assert.equal(runUsageApi.aggregates.byRun[0]!.failed, 1);
  const projectUsageApi = await client.get<{
    records: Array<Record<string, any>>;
    summary: Record<string, any>;
    aggregates: {
      byRun: Array<Record<string, any>>;
      byProject: Array<Record<string, any>>;
      byMission: Array<Record<string, any>>;
    };
  }>("/api/usage?projectId=fixture-usage");
  assert.equal(projectUsageApi.records.length, 2);
  assert.equal(projectUsageApi.summary.tokens.total, 531);
  const projectAggregate = projectUsageApi.aggregates.byProject.find(
    (group) => group.projectId === "fixture-usage",
  );
  assert(projectAggregate);
  assert.equal(projectAggregate.costUsd, 0.1);
  assert.equal(projectAggregate.attempts, 2);
  assert.equal(projectAggregate.runCount, 1);
  const missionUsageApi = await client.get<{
    records: Array<Record<string, any>>;
    summary: Record<string, any>;
    aggregates: {
      byRun: Array<Record<string, any>>;
      byProject: Array<Record<string, any>>;
      byMission: Array<Record<string, any>>;
    };
  }>("/api/usage?missionId=usage-mission");
  assert.equal(missionUsageApi.records.length, 2);
  assert.equal(missionUsageApi.summary.costUsd, 0.1);
  const missionAggregate = missionUsageApi.aggregates.byMission.find(
    (group) => group.missionId === "usage-mission",
  );
  assert(missionAggregate);
  assert.equal(missionAggregate.projectId, "fixture-usage");
  assert.equal(missionAggregate.costUsd, 0.1);
  assert.equal(missionAggregate.attempts, 2);
  for (const payload of [runUsageApi, projectUsageApi, missionUsageApi]) {
    assert(!JSON.stringify(payload).includes(secretPrompt));
    for (const record of payload.records) {
      assert(!("prompt" in record));
      assert(!("reasoning" in record));
    }
  }

  const runShowCli = cli("run", "show", run.id);
  assert(runShowCli.includes("Uso e custo (2 tentativa(s)):"));
  assert(runShowCli.includes("tentativa 1"));
  assert(runShowCli.includes("tentativa 2"));
  assert(runShowCli.includes("Uso: 2 tentativa(s)"));
  assert(runShowCli.includes("custo $0.1"));
  assert(runShowCli.includes("total=531"));
  assert(!runShowCli.includes(secretPrompt));
  const runUsageCli = JSON.parse(
    cli("run", "usage", run.id, "--json"),
  ) as {
    records: Array<Record<string, any>>;
    summary: Record<string, any>;
    aggregates: { byRun: Array<Record<string, any>> };
  };
  assert.equal(runUsageCli.records.length, 2);
  assert.equal(runUsageCli.summary.costUsd, 0.1);
  assert.equal(runUsageCli.aggregates.byRun[0]!.costUsd, 0.1);
  const usageCli = cli("usage", "--project", "fixture-usage");
  assert(usageCli.includes("Escopo: projeto=fixture-usage"));
  assert(usageCli.includes("Uso: 2 tentativa(s)"));
  assert(usageCli.includes("Agregados por Run (1):"));
  assert(usageCli.includes("Agregados por projeto (1):"));
  assert(usageCli.includes("Agregados por Missão (1):"));
  assert(usageCli.includes(`run=${run.id}`));
  assert(usageCli.includes("missão=usage-mission"));
  assert(usageCli.includes("projeto=fixture-usage"));
  assert(!usageCli.includes(secretPrompt));
  const usageJsonCli = JSON.parse(
    cli("usage", "--project", "fixture-usage", "--json"),
  ) as {
    aggregates: {
      byProject: Array<Record<string, any>>;
      byMission: Array<Record<string, any>>;
    };
  };
  assert.equal(
    usageJsonCli.aggregates.byProject.find(
      (group) => group.projectId === "fixture-usage",
    )?.costUsd,
    0.1,
  );
  assert.equal(
    usageJsonCli.aggregates.byMission.find(
      (group) => group.missionId === "usage-mission",
    )?.costUsd,
    0.1,
  );
  const missionShowCli = cli("mission", "show", "usage-mission");
  assert(missionShowCli.includes("Uso e custo da Missão (2 tentativa(s)):"));
  assert(missionShowCli.includes("Uso: 2 tentativa(s)"));
  assert(!missionShowCli.includes(secretPrompt));
  const projectBudgetCli = cli(
    "budget",
    "show",
    "project",
    "fixture-usage",
  );
  assert(projectBudgetCli.includes("reservado $0.1"));
  assert(projectBudgetCli.includes("real $0.03"));
  assert(projectBudgetCli.includes("real $0.07"));
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM budget_reservations WHERE run_id = ${sqlLiteral(run.id)} AND reconciliation_status = 'reconciled'`,
    ),
    "2",
  );
  assert.equal(
    psqlValue(
      `SELECT round(sum(settled_usd)::numeric, 6) FROM budget_reservations WHERE run_id = ${sqlLiteral(run.id)}`,
    ),
    "0.100000",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM attempt_usage WHERE run_id = ${sqlLiteral(run.id)} AND mission_id = 'usage-mission' AND project_id = 'fixture-usage'`,
    ),
    "2",
  );
  assert.equal(
    Number(
      psqlValue(
        `SELECT sum(cost_usd) FROM attempt_usage WHERE run_id = ${sqlLiteral(run.id)}`,
      ),
    ).toFixed(6),
    "0.100000",
  );
  assert.equal(
    psqlValue(
      `SELECT reserved_usd FROM budgets WHERE scope = 'project' AND scope_id = 'fixture-usage'`,
    ),
    "0.1",
  );
  assert.equal(
    psqlValue(
      `SELECT reserved_usd FROM budgets WHERE scope = 'mission' AND scope_id = 'usage-mission'`,
    ),
    "0.1",
  );

  const estimatesApi = await client.get<{
    estimates: Array<Record<string, any>>;
  }>("/api/estimates?projectId=fixture-usage&task=explore");
  const estimateFirst = estimatesApi.estimates.find(
    (entry) => entry.spec === `${models[0]}#low`,
  );
  const estimateSecond = estimatesApi.estimates.find(
    (entry) => entry.spec === `${models[1]}#low`,
  );
  assert(estimateFirst);
  assert.equal(estimateFirst.costUsd, 0.03);
  assert.equal(estimateFirst.source, "history");
  assert.equal(estimateFirst.history[0].runId, run.id);
  assert.equal(estimateFirst.history[0].attempt, 1);
  assert(estimateSecond);
  assert.equal(estimateSecond.costUsd, 0.07);
  const estimatesCli = JSON.parse(
    cli("estimates", "--project", "fixture-usage", "--task", "explore", "--json"),
  ) as { estimates: Array<Record<string, any>> };
  assert.equal(estimatesCli.estimates.length, 2);
  const estimatesCliText = cli(
    "estimates",
    "--project",
    "fixture-usage",
    "--task",
    "explore",
  );
  assert(estimatesCliText.includes("Estimativas"));
  assert(estimatesCliText.includes("origem=history"));
  assert(estimatesCliText.includes("histórico: run="));

  // API and CLI expose current estimates per project, Task and model with
  // origin and supporting history even without an explicit Task filter.
  const estimatesAllApi = await client.get<{
    projectId: string;
    task: string | null;
    estimates: Array<Record<string, any>>;
  }>("/api/estimates?projectId=fixture-usage");
  assert.equal(estimatesAllApi.projectId, "fixture-usage");
  assert.equal(estimatesAllApi.task, null);
  const exploreFirstAll = estimatesAllApi.estimates.find(
    (entry) =>
      entry.task === "explore" && entry.spec === `${models[0]}#low`,
  );
  assert(exploreFirstAll);
  assert.equal(exploreFirstAll.source, "history");
  assert.equal(exploreFirstAll.costUsd, 0.03);
  assert.equal(exploreFirstAll.history[0].runId, run.id);
  assert.equal(exploreFirstAll.history[0].attempt, 1);
  const implementNoHistory = estimatesAllApi.estimates.find(
    (entry) =>
      entry.task === "implement" && entry.spec === `${models[0]}#low`,
  );
  assert(implementNoHistory);
  assert.equal(implementNoHistory.source, "none");
  assert.equal(implementNoHistory.sampleCount, 0);
  assert.deepEqual(implementNoHistory.history, []);
  const estimatesAllCli = JSON.parse(
    cli("estimates", "--project", "fixture-usage", "--json"),
  ) as { task: string | null; estimates: Array<Record<string, any>> };
  assert.equal(estimatesAllCli.task, null);
  assert(
    estimatesAllCli.estimates.some(
      (entry) =>
        entry.task === "explore" &&
        entry.spec === `${models[0]}#low` &&
        entry.source === "history" &&
        entry.history[0].runId === run.id,
    ),
  );
  const estimatesAllCliText = cli("estimates", "--project", "fixture-usage");
  assert(estimatesAllCliText.includes("task=explore"));
  assert(estimatesAllCliText.includes("origem=history"));
  assert(estimatesAllCliText.includes("run=" + run.id));

  // Scenario A2: the recalibrated observed estimate feeds selection and budget
  // reservation for the next Run in the same project/Task.
  const simpleRun = await createRun(
    "fixture-usage",
    "USAGE-SIMPLE",
    "USAGE-SIMPLE",
  );
  const simpleFinished = await waitTerminal(simpleRun.id);
  assert.equal(simpleFinished.run.status, "succeeded");
  const simpleDecision = simpleFinished.selectionDecision;
  assert(simpleDecision);
  assert.equal(simpleDecision.choice?.spec, `${models[0]}#low`);
  assert.equal(simpleDecision.choice?.estimate.costUsd, 0.03);
  assert.equal(simpleDecision.choice?.estimate.source, "observed");
  assert.equal(simpleDecision.choice?.estimate.sampleCount, 1);
  assert.equal(simpleDecision.choice?.estimate.history[0]?.runId, run.id);
  assert.equal(simpleDecision.choice?.estimate.history[0]?.attempt, 1);
  assert.equal(simpleDecision.choice?.estimate.history[0]?.outcome, "failed");
  assert.equal(
    simpleDecision.choice?.estimate.history[0]?.failureCause,
    "model-unavailable",
  );
  const simpleDetail = await detail(simpleRun.id);
  const simpleSelectionEvent = simpleDetail.events.find(
    (event) => event.type === "selection.decided",
  );
  assert(simpleSelectionEvent);
  assert.equal(
    simpleSelectionEvent.data.choice.estimate.history[0].runId,
    run.id,
  );
  for (const type of ["budget.checked", "budget.reserved"]) {
    const budgetEvent = simpleDetail.events.find(
      (event) => event.type === type,
    );
    assert(budgetEvent);
    assert.equal(budgetEvent.data.amountUsd, 0.03);
    assert.equal(budgetEvent.data.estimate.history[0].runId, run.id);
  }
  const simpleSelectionCli = cli("run", "selection", simpleRun.id);
  assert(simpleSelectionCli.includes("origem observed"));
  assert(simpleSelectionCli.includes("1 amostra(s)"));
  assert(simpleSelectionCli.includes(`histórico: run=${run.id}`));
  const simpleBudget = await client.get<{
    reservations: Array<Record<string, any>>;
  }>("/api/budgets/project/fixture-usage");
  const simpleReservation = simpleBudget.reservations.find(
    (reservation) => reservation.runId === simpleRun.id,
  );
  assert(simpleReservation);
  assert.equal(simpleReservation.estimate.costUsd, 0.03);
  assert.equal(simpleReservation.estimate.source, "observed");
  assert.equal(simpleReservation.estimate.history[0].runId, run.id);
  const simpleBudgetCli = cli("budget", "show", "project", "fixture-usage");
  assert(simpleBudgetCli.includes("estimativa custo $0.03"));
  assert(simpleBudgetCli.includes(`histórico: run=${run.id}`));
  assert.equal(
    psqlValue(
      `SELECT amount_usd FROM budget_reservations WHERE run_id = ${sqlLiteral(simpleRun.id)} AND attempt = 1`,
    ),
    "0.03",
  );
  assert.equal(
    psqlValue(
      `SELECT estimate->>'source' FROM budget_reservations WHERE run_id = ${sqlLiteral(simpleRun.id)} AND attempt = 1`,
    ),
    "observed",
  );
  assert.equal(
    psqlValue(
      `SELECT actual_cost_usd FROM budget_reservations WHERE run_id = ${sqlLiteral(simpleRun.id)} AND attempt = 1`,
    ),
    "0.02",
  );
  assert.equal(
    psqlValue(
      `SELECT reserved_usd FROM budgets WHERE scope = 'project' AND scope_id = 'fixture-usage'`,
    ),
    "0.12",
  );
  assert.equal((await detail(run.id)).usage?.length, 2);
  const missionUsageAfter = await client.get<{
    records: Array<Record<string, any>>;
    summary: Record<string, any>;
    aggregates: { byMission: Array<Record<string, any>> };
  }>("/api/usage?missionId=usage-mission");
  assert.equal(missionUsageAfter.records.length, 2);
  assert.equal(
    missionUsageAfter.aggregates.byMission.find(
      (group) => group.missionId === "usage-mission",
    )?.costUsd,
    0.1,
  );

  // Scenario A3: the status exposes usage/cost per attempt and the
  // deterministic aggregates by Run, project and Mission without prompts.
  const usageStatus = await client.get<{
    usage: Array<Record<string, any>>;
    usageSummary: Record<string, any>;
    usageAggregates: {
      overall: Record<string, any>;
      byRun: Array<Record<string, any>>;
      byProject: Array<Record<string, any>>;
      byMission: Array<Record<string, any>>;
    };
    recentRuns: Array<{
      id: string;
      usageSummary?: Record<string, any>;
    }>;
  }>("/api/status");
  const scopedUsage = await client.get<{
    records: Array<Record<string, any>>;
    summary: Record<string, any>;
    aggregates: {
      byRun: Array<Record<string, any>>;
      byProject: Array<Record<string, any>>;
      byMission: Array<Record<string, any>>;
    };
  }>(`/api/usage?projectId=fixture-usage`);
  const fixtureUsageRecords = usageStatus.usage.filter(
    (record) => record.projectId === "fixture-usage",
  );
  assert.equal(fixtureUsageRecords.length, 3);
  assert.equal(scopedUsage.records.length, 3);
  assert.equal(scopedUsage.summary.costUsd, 0.12);
  assert(usageStatus.usageSummary.costUsd >= 0.12);
  const statusRunAggregate = usageStatus.usageAggregates.byRun.find(
    (group) => group.runId === run.id,
  );
  assert(statusRunAggregate);
  assert.equal(statusRunAggregate.costUsd, 0.1);
  assert.equal(statusRunAggregate.attempts, 2);
  assert.equal(statusRunAggregate.failed, 1);
  assert.equal(statusRunAggregate.succeeded, 1);
  assert.equal(statusRunAggregate.missionId, "usage-mission");
  const statusSimpleAggregate =
    usageStatus.usageAggregates.byRun.find(
      (group) => group.runId === simpleRun.id,
    );
  assert(statusSimpleAggregate);
  assert.equal(statusSimpleAggregate.costUsd, 0.02);
  const statusProjectAggregate =
    usageStatus.usageAggregates.byProject.find(
      (group) => group.projectId === "fixture-usage",
    );
  assert(statusProjectAggregate);
  assert.equal(statusProjectAggregate.costUsd, 0.12);
  assert.equal(statusProjectAggregate.attempts, 3);
  assert.equal(statusProjectAggregate.runCount, 2);
  const statusMissionAggregate =
    usageStatus.usageAggregates.byMission.find(
      (group) => group.missionId === "usage-mission",
    );
  assert(statusMissionAggregate);
  assert.equal(statusMissionAggregate.projectId, "fixture-usage");
  assert.equal(statusMissionAggregate.costUsd, 0.1);
  assert.equal(statusMissionAggregate.attempts, 2);
  const recentRun = usageStatus.recentRuns.find(
    (entry) => entry.id === run.id,
  );
  assert(recentRun?.usageSummary);
  assert.equal(recentRun.usageSummary.costUsd, 0.1);
  assert.equal(recentRun.usageSummary.attempts, 2);
  const usagePayload = JSON.stringify({
    usage: usageStatus.usage,
    usageSummary: usageStatus.usageSummary,
    usageAggregates: usageStatus.usageAggregates,
    recentRunUsage: usageStatus.recentRuns.map((entry) => ({
      id: entry.id,
      usageSummary: entry.usageSummary,
    })),
  });
  assert(!usagePayload.includes(secretPrompt));
  assert(!usagePayload.includes("USAGE-FALLBACK"));
  for (const record of usageStatus.usage) {
    assert(!("prompt" in record));
    assert(!("reasoning" in record));
  }

  // Scenario A4: new real consumption changes the recalibrated estimate and
  // feeds the next selection, budget reservation and Fallback choice without
  // leaving project policy.
  const fallbackAgain = await createRun(
    "fixture-usage",
    "USAGE-FALLBACK-AGAIN",
    "USAGE-FALLBACK-AGAIN",
  );
  const fallbackAgainFinished = await waitTerminal(fallbackAgain.id);
  assert.equal(
    fallbackAgainFinished.run.status,
    "succeeded",
    JSON.stringify(fallbackAgainFinished),
  );
  const fallbackAgainEvents = fallbackAgainFinished.events.filter(
    (event) => event.type === "selection.decided",
  );
  assert.equal(fallbackAgainEvents.length, 2);
  const firstAttemptSelection = fallbackAgainEvents.find(
    (event) => event.data.choice?.spec === `${models[0]}#low`,
  );
  const fallbackSelection = fallbackAgainEvents.find(
    (event) => event.data.choice?.spec === `${models[1]}#low`,
  );
  assert(firstAttemptSelection);
  assert(fallbackSelection);
  assert.equal(firstAttemptSelection.data.choice.estimate.costUsd, 0.025);
  assert.equal(firstAttemptSelection.data.choice.estimate.source, "observed");
  assert.equal(firstAttemptSelection.data.choice.estimate.sampleCount, 2);
  assert.deepEqual(
    firstAttemptSelection.data.choice.estimate.history.map(
      (entry: Record<string, any>) => [
        entry.runId,
        entry.attempt,
        entry.costUsd,
        entry.outcome,
      ],
    ),
    [
      [simpleRun.id, 1, 0.02, "succeeded"],
      [run.id, 1, 0.03, "failed"],
    ],
  );
  assert.equal(fallbackSelection.data.choice.estimate.costUsd, 0.07);
  assert.equal(fallbackSelection.data.choice.estimate.source, "observed");
  assert.equal(fallbackSelection.data.choice.estimate.sampleCount, 1);
  assert.equal(
    fallbackSelection.data.choice.estimate.history[0].runId,
    run.id,
  );
  assert.equal(
    fallbackSelection.data.choice.estimate.history[0].attempt,
    2,
  );
  assert.equal(
    fallbackSelection.data.choice.estimate.history[0].outcome,
    "succeeded",
  );
  const fallbackAgainBudget = await client.get<{
    reservations: Array<Record<string, any>>;
  }>("/api/budgets/project/fixture-usage");
  const fallbackAgainReservations = fallbackAgainBudget.reservations.filter(
    (reservation) => reservation.runId === fallbackAgain.id,
  );
  assert.equal(fallbackAgainReservations.length, 2);
  assert.equal(fallbackAgainReservations[0]!.amountUsd, 0.025);
  assert.equal(
    fallbackAgainReservations[0]!.estimate.history[0].runId,
    simpleRun.id,
  );
  assert.equal(fallbackAgainReservations[1]!.amountUsd, 0.07);
  assert.equal(
    fallbackAgainReservations[1]!.estimate.history[0].runId,
    run.id,
  );
  assert.equal(
    psqlValue(
      `SELECT amount_usd FROM budget_reservations WHERE run_id = ${sqlLiteral(fallbackAgain.id)} AND attempt = 1`,
    ),
    "0.025",
  );
  assert.equal(
    psqlValue(
      `SELECT amount_usd FROM budget_reservations WHERE run_id = ${sqlLiteral(fallbackAgain.id)} AND attempt = 2`,
    ),
    "0.07",
  );
  for (const type of ["budget.checked", "budget.reserved"]) {
    const events = fallbackAgainFinished.events.filter(
      (event) => event.type === type,
    );
    assert.equal(events.length, 2);
    const firstBudgetEvent = events.find(
      (event) => event.data.amountUsd === 0.025,
    );
    const secondBudgetEvent = events.find(
      (event) => event.data.amountUsd === 0.07,
    );
    assert(firstBudgetEvent);
    assert(secondBudgetEvent);
    assert.equal(
      firstBudgetEvent.data.estimate.history[0].runId,
      simpleRun.id,
    );
    assert.equal(
      secondBudgetEvent.data.estimate.history[0].runId,
      run.id,
    );
  }
  assert.equal(fallbackAgainFinished.usage?.length, 2);
  const estimatesAfterChange = await client.get<{
    estimates: Array<Record<string, any>>;
  }>("/api/estimates?projectId=fixture-usage&task=explore");
  const changedFirst = estimatesAfterChange.estimates.find(
    (entry) => entry.spec === `${models[0]}#low`,
  );
  const changedSecond = estimatesAfterChange.estimates.find(
    (entry) => entry.spec === `${models[1]}#low`,
  );
  assert(changedFirst);
  assert.equal(changedFirst.costUsd, 0.03);
  assert.equal(changedFirst.sampleCount, 3);
  assert.deepEqual(
    changedFirst.history.map((entry: Record<string, any>) => entry.runId).sort(),
    [run.id, simpleRun.id, fallbackAgain.id].sort(),
  );
  assert(changedSecond);
  assert.equal(changedSecond.costUsd, 0.07);
  assert.equal(changedSecond.sampleCount, 2);
  assert.deepEqual(
    changedSecond.history.map((entry: Record<string, any>) => entry.runId).sort(),
    [run.id, fallbackAgain.id].sort(),
  );
  const fallbackAgainSelectionCli = cli(
    "run",
    "selection",
    fallbackAgain.id,
  );
  assert(fallbackAgainSelectionCli.includes("origem observed"));
  assert(fallbackAgainSelectionCli.includes(`histórico: run=${run.id}`));

  // Scenario B: a Harness failure reports cost above the limit. The real
  // reported cost is stored, but budget reconciliation caps the debit at the
  // limit and blocks a new attempt before any further Harness process.
  await client.post("/api/projects", {
    id: "fixture-usage-cap",
    name: "fixture-usage-cap",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: [`${models[0]}#low`],
      allowedRunnerProfiles: ["usage-runner-profile"],
      maxConcurrentRuns: 4,
      maxAttempts: 2,
      maxAttemptCostUsd: 0.1,
    },
  });
  await client.post("/api/budgets", {
    scope: "project",
    scopeId: "fixture-usage-cap",
    limitUsd: 0.1,
  });
  const capSecret = "usage-cap-secret-789";
  const capRun = await createRun(
    "fixture-usage-cap",
    "USAGE-OVERLIMIT",
    `USAGE-OVERLIMIT ${capSecret}`,
  );
  const capFinished = await waitTerminal(capRun.id);
  assert.equal(capFinished.run.status, "blocked", JSON.stringify(capFinished));
  assert.equal(capFinished.run.result?.reason, "budget-exhausted");
  assert.equal(
    capFinished.events.filter((event) => event.type === "model.attempt").length,
    1,
  );
  assert.equal(opencodeRunsFor(capRun.id), 1);
  const cappedEvent = capFinished.events.find(
    (event) => event.type === "budget.reconciled",
  );
  assert(cappedEvent);
  assert.equal(cappedEvent.data.actualCostUsd, 5);
  assert.equal(cappedEvent.data.settledUsd, 0.1);
  assert.equal(cappedEvent.data.cappedUsd, 4.9);
  assert.equal(cappedEvent.data.harnessFailure, true);
  assert.equal(cappedEvent.data.reason, "capped");
  assert.equal(capFinished.usage?.length, 1);
  assert.equal(capFinished.usage?.[0]?.costUsd, 5);
  assert(!JSON.stringify(capFinished.events).includes(capSecret));
  assert.equal(
    psqlValue(
      `SELECT cost_usd FROM attempt_usage WHERE run_id = ${sqlLiteral(capRun.id)} AND attempt = 1`,
    ),
    "5",
  );
  assert.equal(
    psqlValue(
      `SELECT reconciliation_status FROM budget_reservations WHERE run_id = ${sqlLiteral(capRun.id)} AND attempt = 1`,
    ),
    "capped",
  );
  assert.equal(
    psqlValue(
      `SELECT capped_usd FROM budget_reservations WHERE run_id = ${sqlLiteral(capRun.id)} AND attempt = 1`,
    ),
    "4.9",
  );
  assert.equal(
    psqlValue(
      `SELECT settled_usd FROM budget_reservations WHERE run_id = ${sqlLiteral(capRun.id)} AND attempt = 1`,
    ),
    "0.1",
  );
  assert.equal(
    psqlValue(
      `SELECT reserved_usd <= limit_usd AND reserved_usd = 0.1 AND limit_usd = 0.1 FROM budgets WHERE scope = 'project' AND scope_id = 'fixture-usage-cap'`,
    ),
    "t",
  );
  const capBudgetCli = cli("budget", "show", "project", "fixture-usage-cap");
  assert(capBudgetCli.includes("excedente limitado $4.9"));
  const capUsage = await client.get<{
    records: Array<Record<string, any>>;
    summary: Record<string, any>;
  }>(`/api/usage?runId=${capRun.id}`);
  assert.equal(capUsage.records[0].failureCause, "quota-exhausted");
  assert.equal(capUsage.summary.costUsd, 5);
  usageRunner.kill("SIGKILL");
  await wait(
    async () =>
      usageRunner.exitCode !== null || usageRunner.signalCode !== null,
  );
}
