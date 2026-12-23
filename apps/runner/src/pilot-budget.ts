import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface BudgetPilotRunView {
  id: string;
  status?: string;
  error?: string | null;
  missionId?: string | null;
  result?: Record<string, any> | null;
  budgets?: Array<Record<string, any>>;
  budgetReservations?: Array<Record<string, any>>;
  [key: string]: any;
}

export interface BudgetPilotRunDetail {
  run: BudgetPilotRunView;
  events: Array<{ type: string; data: Record<string, any> }>;
  budgets?: Array<Record<string, any>>;
  budgetReservations?: Array<Record<string, any>>;
  [key: string]: any;
}

export interface BudgetPilotContext {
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
  detail: (id: string) => Promise<BudgetPilotRunDetail>;
  createdDatabases: string[];
  defaultRunDatabaseName: (runId: string) => string;
}

export async function runBudgetPilot(
  ctx: BudgetPilotContext,
): Promise<void> {
  const {
    root,
    url,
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
  const markerLog = join(root, "opencode-invocations.log");
  const markerInvocations = () =>
    existsSync(markerLog)
      ? readFileSync(markerLog, "utf8").split("\n").filter(Boolean).length
      : 0;
  const opencodeLog = join(root, "opencode.log");
  const opencodeRunsFor = (runId: string) =>
    existsSync(opencodeLog)
      ? readFileSync(opencodeLog, "utf8")
          .split("\n")
          .filter((line) => line.includes(`sf-${runId}`)).length
      : 0;
  const catalogCalls = () =>
    existsSync(opencodeLog)
      ? readFileSync(opencodeLog, "utf8")
          .split("\n")
          .filter((line) => line.trim() === "models").length
      : 0;

  const createRun = async (
    projectId: string,
    ticketRef: string,
    prompt: string,
    extra: { priority?: number; missionId?: string } = {},
  ) => {
    const created = await client.post<BudgetPilotRunView>("/api/runs", {
      projectId,
      task: "explore",
      ticketRef,
      prompt,
      requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
      ...(extra.priority !== undefined ? { priority: extra.priority } : {}),
      ...(extra.missionId ? { missionId: extra.missionId } : {}),
    });
    createdDatabases.push(defaultRunDatabaseName(created.id));
    return created;
  };
  const scheduleCleanup = (runId: string) => {
    createdDatabases.push(defaultRunDatabaseName(runId));
  };
  void scheduleCleanup;

  const manualRunnerId = "budget-manual-runner";
  const manualProfile = "budget-manual-profile";
  const manualHeartbeat = async (
    runnerId = manualRunnerId,
    profile = manualProfile,
    host = "budget-manual-host",
    options: { freeDiskMb?: number } = {},
  ) => {
    const nowIso = new Date().toISOString();
    const workspaceRoot = `/tmp/${runnerId}`;
    await client.post("/api/runners", {
      id: runnerId,
      name: runnerId,
      kind: "temporary",
      profile,
      host,
      workspaceRoot,
      capabilities: { tasks: ["explore"] },
      measurementLimits: [],
      margins: {},
    });
    await client.post("/api/runners/heartbeat", {
      id: runnerId,
      name: runnerId,
      kind: "temporary",
      host,
      workspaceRoot,
      totalDiskMb: 200000,
      freeDiskMb: options.freeDiskMb ?? 150000,
      totalMemoryMb: 32768,
      availableMemoryMb: 16384,
      swapUsedMb: 0,
      cpuCount: 8,
      load1: 0,
      load5: 0,
      load15: 0,
      activeRuns: 0,
      measuredAt: nowIso,
      reconciled: true,
    });
  };
  const claimAndConfirm = async (
    expectedRunId: string,
    runnerId = manualRunnerId,
    host = "budget-manual-host",
  ) => {
    await manualHeartbeat(runnerId, manualProfile, host);
    const claimed = await client.post<{
      run: BudgetPilotRunView;
      offer: { id: string };
    } | null>("/api/runs/claim", { runnerId });
    assert(claimed);
    assert.equal(claimed.run.id, expectedRunId);
    await manualHeartbeat(runnerId, manualProfile, host);
    const confirmed = await client.post<{
      run: BudgetPilotRunView & { fencingToken: number };
    }>(`/api/offers/${claimed.offer.id}/confirm`, { runnerId });
    return confirmed.run;
  };
  const rawPermit = async (
    runId: string,
    fencingToken: number,
    available: string[],
    attempted: string[],
    runnerId = manualRunnerId,
  ) => {
    const response = await fetch(`${url}/api/runs/${runId}/permit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId,
        fencingToken,
        available,
        attempted,
      }),
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, any> | null,
    };
  };
  const cancelRun = async (
    runId: string,
    fencingToken: number,
    runnerId = manualRunnerId,
  ) => {
    await client.post(`/api/runs/${runId}/status`, {
      runnerId,
      fencingToken,
      status: "cancelled",
      error: "budget pilot cleanup",
    });
  };
  const budgetDetail = async (scope: string, scopeId: string) =>
    client.get<Record<string, any>>(
      `/api/budgets/${encodeURIComponent(scope)}/${encodeURIComponent(scopeId)}`,
    );

  // Scenario A: configure budgets per Run, project and Mission via CLI/API,
  // reserve before each attempt, debit all applicable scopes and block an
  // exhausted Run with an auditable reason and no new Harness process.
  await client.post("/api/projects", {
    id: "fixture-budget-a",
    name: "fixture-budget-a",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: [`${models[0]}#low`, `${models[1]}#low`],
      allowedRunnerProfiles: [manualProfile],
      maxConcurrentRuns: 4,
      maxAttempts: 3,
      maxAttemptCostUsd: 0.25,
    },
  });
  const missionCli = JSON.parse(
    cli(
      "mission",
      "create",
      "--id",
      "budget-mission-a",
      "--name",
      "Budget Mission A",
      "--project",
      "fixture-budget-a",
      "--json",
    ),
  ) as { id: string };
  assert.equal(missionCli.id, "budget-mission-a");
  const secretPrompt = "budget-prompt-secret-token-789";
  const runA = await createRun(
    "fixture-budget-a",
    "BUDGET-A-EXHAUST",
    `read\n\n${secretPrompt}`,
    { missionId: "budget-mission-a" },
  );
  const projectBudgetCli = JSON.parse(
    cli(
      "budget",
      "set",
      "--scope",
      "project",
      "--id",
      "fixture-budget-a",
      "--limit-usd",
      "0.5",
      "--json",
    ),
  ) as Record<string, any>;
  assert.equal(projectBudgetCli.scope, "project");
  assert.equal(projectBudgetCli.scopeId, "fixture-budget-a");
  assert.equal(projectBudgetCli.limitUsd, 0.5);
  assert.equal(projectBudgetCli.remainingUsd, 0.5);
  await client.post("/api/budgets", {
    scope: "mission",
    scopeId: "budget-mission-a",
    limitUsd: 0.5,
  });
  const runBudgetCli = JSON.parse(
    cli(
      "budget",
      "set",
      "--scope",
      "run",
      "--id",
      runA.id,
      "--limit-usd",
      "0.5",
      "--json",
    ),
  ) as Record<string, any>;
  assert.equal(runBudgetCli.scope, "run");
  assert.equal(runBudgetCli.scopeId, runA.id);
  const applicableCli = JSON.parse(
    cli("budgets", "--run", runA.id, "--json"),
  ) as Array<Record<string, any>>;
  assert.deepEqual(
    applicableCli.map((entry) => [entry.scope, entry.scopeId]),
    [
      ["run", runA.id],
      ["project", "fixture-budget-a"],
      ["mission", "budget-mission-a"],
    ],
  );
  const budgetsListCli = cli("budgets", "--run", runA.id);
  assert(budgetsListCli.includes(`run:${runA.id}`));
  assert(budgetsListCli.includes("project:fixture-budget-a"));
  assert(budgetsListCli.includes("mission:budget-mission-a"));
  const budgetShowBefore = cli("budget", "show", "project", "fixture-budget-a");
  assert(budgetShowBefore.includes("Orçamento project:fixture-budget-a"));
  assert(budgetShowBefore.includes("Consumo (0):"));

  const confirmedA = await claimAndConfirm(runA.id);
  const markerBefore = markerInvocations();
  const availableA = [models[0], models[1]];
  const firstPermit = await rawPermit(
    runA.id,
    confirmedA.fencingToken,
    availableA,
    [],
  );
  assert.equal(firstPermit.status, 200);
  assert(firstPermit.body?.candidate);
  const spec1 = firstPermit.body!.selection.choice.spec as string;
  assert(firstPermit.body!.selection.choice.estimate);
  const budgetAfterFirst = await budgetDetail("project", "fixture-budget-a");
  assert.equal(budgetAfterFirst.reservedUsd, 0.25);
  assert.equal(budgetAfterFirst.remainingUsd, 0.25);
  assert.equal(budgetAfterFirst.reservations.length, 1);
  assert.equal(budgetAfterFirst.reservations[0].amountUsd, 0.25);
  assert.equal(budgetAfterFirst.reservations[0].scopes.length, 3);
  for (const scope of ["run", "project", "mission"]) {
    const detailScope = await budgetDetail(
      scope,
      scope === "run"
        ? runA.id
        : scope === "project"
          ? "fixture-budget-a"
          : "budget-mission-a",
    );
    assert.equal(detailScope.reservedUsd, 0.25);
    assert.equal(detailScope.remainingUsd, 0.25);
  }

  const belowReserved = await fetch(`${url}/api/budgets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      scope: "project",
      scopeId: "fixture-budget-a",
      limitUsd: 0.1,
    }),
  });
  assert.equal(belowReserved.status, 409);

  const secondPermit = await rawPermit(
    runA.id,
    confirmedA.fencingToken,
    availableA,
    [spec1],
  );
  assert.equal(secondPermit.status, 200);
  assert(secondPermit.body?.candidate);
  const spec2 = secondPermit.body!.selection.choice.spec as string;
  assert.notEqual(spec2, spec1);
  const projectAfterSecond = await budgetDetail(
    "project",
    "fixture-budget-a",
  );
  assert.equal(projectAfterSecond.reservedUsd, 0.5);
  assert.equal(projectAfterSecond.remainingUsd, 0);
  assert.equal(projectAfterSecond.reservations.length, 2);

  const thirdPermit = await rawPermit(
    runA.id,
    confirmedA.fencingToken,
    availableA,
    [spec1, spec2],
  );
  assert.equal(thirdPermit.status, 200);
  assert.equal(thirdPermit.body?.blocked, true);
  assert.equal(thirdPermit.body?.reason, "budget-exhausted");
  assert(String(thirdPermit.body?.error).includes("budget exhausted"));
  assert.equal(markerInvocations(), markerBefore);
  const detailA = await detail(runA.id);
  assert.equal(detailA.run.status, "blocked");
  assert(String(detailA.run.error).includes("budget exhausted"));
  assert.equal(detailA.run.result?.reason, "budget-exhausted");
  assert.equal(
    detailA.events.filter((event) => event.type === "model.attempt").length,
    2,
  );
  assert.equal(
    detailA.events.filter((event) => event.type === "budget.reserved").length,
    2,
  );
  assert.equal(
    detailA.events.filter((event) => event.type === "budget.blocked").length,
    1,
  );
  assert(
    detailA.events.some(
      (event) =>
        event.type === "budget.checked" && event.data.outcome === "exhausted",
    ),
  );
  assert(!JSON.stringify(detailA.events).includes(secretPrompt));

  assert.equal(
    psqlValue(
      `SELECT reserved_usd FROM budgets WHERE scope = 'project' AND scope_id = 'fixture-budget-a'`,
    ),
    "0.5",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM budget_reservations WHERE run_id = ${sqlLiteral(runA.id)}`,
    ),
    "2",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM budget_debits WHERE reservation_id IN (SELECT id FROM budget_reservations WHERE run_id = ${sqlLiteral(runA.id)})`,
    ),
    "6",
  );
  assert.equal(
    psqlValue(
      `SELECT bool_and(reserved_usd <= limit_usd + 0.000000001) FROM budgets WHERE project_id = 'fixture-budget-a'`,
    ),
    "t",
  );
  const runShowCli = cli("run", "show", runA.id);
  assert(runShowCli.includes("Orçamentos (3):"));
  assert(runShowCli.includes("Consumo de orçamento (2):"));
  assert(runShowCli.includes(`run:${runA.id}`));
  const runShowJson = JSON.parse(cli("run", "show", runA.id, "--json")) as {
    budgets?: Array<Record<string, any>>;
    budgetReservations?: Array<Record<string, any>>;
  };
  assert.equal(runShowJson.budgets?.length, 3);
  assert.equal(runShowJson.budgetReservations?.length, 2);
  const budgetShowAfter = cli(
    "budget",
    "show",
    "project",
    "fixture-budget-a",
  );
  assert(budgetShowAfter.includes("reservado $0.5"));
  assert(budgetShowAfter.includes("restante $0"));
  assert(budgetShowAfter.includes("Consumo (2):"));
  const budgetEvents = await client.get<Array<Record<string, any>>>(
    `/api/events?runId=${runA.id}&types=budget.configured,budget.checked,budget.reserved,budget.blocked&limit=100`,
  );
  for (const type of [
    "budget.configured",
    "budget.checked",
    "budget.reserved",
    "budget.blocked",
  ]) {
    assert(budgetEvents.some((event) => event.type === type), type);
  }
  assert(!JSON.stringify(budgetEvents).includes(secretPrompt));

  // Scenario B: two concurrent permits compete for the last budget unit.
  await client.post("/api/projects", {
    id: "fixture-budget-race",
    name: "fixture-budget-race",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: [`${models[1]}#low`],
      allowedRunnerProfiles: [manualProfile],
      maxConcurrentRuns: 4,
      maxAttempts: 2,
      maxAttemptCostUsd: 0.5,
    },
  });
  await client.post("/api/budgets", {
    scope: "project",
    scopeId: "fixture-budget-race",
    limitUsd: 0.5,
  });
  const raceA = await createRun("fixture-budget-race", "BUDGET-RACE-A", "read", {
    priority: 1000,
  });
  const raceB = await createRun("fixture-budget-race", "BUDGET-RACE-B", "read", {
    priority: 900,
  });
  const confirmedRaceA = await claimAndConfirm(raceA.id);
  const raceRunnerB = "budget-race-runner-2";
  await manualHeartbeat(
    manualRunnerId,
    manualProfile,
    "budget-manual-host",
    { freeDiskMb: 100 },
  );
  const confirmedRaceB = await claimAndConfirm(
    raceB.id,
    raceRunnerB,
    "budget-race-host-2",
  );
  const raceResults = await Promise.all([
    rawPermit(raceA.id, confirmedRaceA.fencingToken, [models[1]], []),
    rawPermit(
      raceB.id,
      confirmedRaceB.fencingToken,
      [models[1]],
      [],
      raceRunnerB,
    ),
  ]);
  for (const result of raceResults) assert.equal(result.status, 200);
  const winners = raceResults.filter((result) => result.body?.candidate);
  const blocked = raceResults.filter((result) => result.body?.blocked === true);
  assert.equal(winners.length, 1);
  assert.equal(blocked.length, 1);
  assert(
    ["budget-exhausted", "budget-insufficient"].includes(
      blocked[0]!.body!.reason,
    ),
  );
  const winnerRunId =
    raceResults[0]!.body?.candidate ? raceA.id : raceB.id;
  const blockedRunId = winnerRunId === raceA.id ? raceB.id : raceA.id;
  assert.equal(
    psqlValue(
      `SELECT reserved_usd FROM budgets WHERE scope = 'project' AND scope_id = 'fixture-budget-race'`,
    ),
    "0.5",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM budget_reservations WHERE project_id = 'fixture-budget-race'`,
    ),
    "1",
  );
  const winnerDetail = await detail(winnerRunId);
  assert.equal(
    winnerDetail.events.filter((event) => event.type === "model.attempt")
      .length,
    1,
  );
  const blockedDetail = await detail(blockedRunId);
  assert.equal(blockedDetail.run.status, "blocked");
  assert.equal(
    blockedDetail.events.filter((event) => event.type === "model.attempt")
      .length,
    0,
  );
  assert.equal(
    blockedDetail.events.filter((event) => event.type === "budget.blocked")
      .length,
    1,
  );
  await cancelRun(
    winnerRunId,
    winnerRunId === raceA.id
      ? confirmedRaceA.fencingToken
      : confirmedRaceB.fencingToken,
    winnerRunId === raceA.id ? manualRunnerId : raceRunnerB,
  );

  // Scenario C: real Runner with a Harness timeout. The first attempt reserves
  // the whole budget, fails in the Harness, and the next permit is blocked
  // before a second process, never debiting beyond the limit.
  await client.post("/api/projects", {
    id: "fixture-budget-harness",
    name: "fixture-budget-harness",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: [`${models[0]}#low`, `${models[1]}#low`],
      allowedRunnerProfiles: ["budget-runner-profile"],
      maxConcurrentRuns: 2,
      maxAttempts: 2,
      maxAttemptCostUsd: 0.25,
    },
  });
  await client.post("/api/budgets", {
    scope: "project",
    scopeId: "fixture-budget-harness",
    limitUsd: 0.25,
  });
  const budgetRunner = start("runner", {
    FACTORY_RUNNER_ID: "budget-runner",
    FACTORY_RUNNER_NAME: "Budget Runner",
    FACTORY_RUNNER_PROFILE: "budget-runner-profile",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_HOST: "budget-pilot-host",
    FACTORY_RUNNER_WORKSPACE_ROOT: join(root, "runtime-budget"),
    FACTORY_LOCK_PORT: String(lockPort),
    FACTORY_RECONCILE_MS: "600000",
    FACTORY_OPENCODE_TIMEOUT_MS: "800",
  });
  extraRunners.push(budgetRunner);
  await wait(async () => {
    const runners = await client.get<
      Array<{
        id: string;
        health?: { status?: string };
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const entry = runners.find((runner) => runner.id === "budget-runner");
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired !== true
    );
  });
  const harnessRun = await createRun(
    "fixture-budget-harness",
    "BUDGET-HARNESS-TIMEOUT",
    "read",
  );
  await wait(async () => {
    const current = await detail(harnessRun.id);
    return ["blocked", "failed", "succeeded"].includes(
      current.run.status ?? "",
    );
  });
  const harnessDetail = await detail(harnessRun.id);
  assert.equal(harnessDetail.run.status, "blocked");
  assert(String(harnessDetail.run.error).includes("budget exhausted"));
  assert.equal(harnessDetail.run.result?.reason, "budget-exhausted");
  assert.equal(
    harnessDetail.events.filter((event) => event.type === "model.attempt")
      .length,
    1,
  );
  assert.equal(
    harnessDetail.events.filter((event) => event.type === "budget.reserved")
      .length,
    1,
  );
  assert.equal(
    harnessDetail.events.filter((event) => event.type === "budget.blocked")
      .length,
    1,
  );
  assert(
    harnessDetail.events.some(
      (event) =>
        event.type === "budget.checked" &&
        event.data.outcome === "exhausted",
    ),
  );
  assert(
    harnessDetail.events.some((event) => event.type === "model.failed"),
  );
  assert.equal(harnessDetail.usage?.length, 1);
  assert.equal(harnessDetail.usage?.[0]?.attempt, 1);
  assert.equal(harnessDetail.usage?.[0]?.costUsd, null);
  assert.equal(harnessDetail.usage?.[0]?.outcome, "failed");
  assert.equal(harnessDetail.usage?.[0]?.failureCause, "harness-failure");
  assert(Number(harnessDetail.usage?.[0]?.durationMs) >= 0);
  assert.equal(
    harnessDetail.budgetReservations?.[0]?.reconciliationStatus,
    "no-usage",
  );
  assert(
    harnessDetail.events.some(
      (event) =>
        event.type === "budget.reconciled" &&
        event.data.reason === "no-usage",
    ),
  );
  assert.equal(opencodeRunsFor(harnessRun.id), 1);
  assert.equal(
    psqlValue(
      `SELECT reserved_usd FROM budgets WHERE scope = 'project' AND scope_id = 'fixture-budget-harness'`,
    ),
    "0.25",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM budget_reservations WHERE run_id = ${sqlLiteral(harnessRun.id)}`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT bool_and(reserved_usd <= limit_usd + 0.000000001) FROM budgets WHERE project_id = 'fixture-budget-harness'`,
    ),
    "t",
  );

  // Scenario D: a real Runner receives an already exhausted project budget and
  // is blocked before `opencode models`, worktree or Harness process.
  await client.post("/api/projects", {
    id: "fixture-budget-preblock",
    name: "fixture-budget-preblock",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: [`${models[0]}#low`],
      allowedRunnerProfiles: ["budget-runner-profile"],
      maxConcurrentRuns: 2,
      maxAttempts: 1,
      maxAttemptCostUsd: 0.1,
    },
  });
  await client.post("/api/budgets", {
    scope: "project",
    scopeId: "fixture-budget-preblock",
    limitUsd: 0,
  });
  const catalogBefore = catalogCalls();
  const markerBeforePreblock = markerInvocations();
  const preblockRun = await createRun(
    "fixture-budget-preblock",
    "BUDGET-PREBLOCK",
    "read",
  );
  await wait(async () => {
    const current = await detail(preblockRun.id);
    return ["blocked", "failed", "succeeded"].includes(
      current.run.status ?? "",
    );
  });
  const preblockDetail = await detail(preblockRun.id);
  assert.equal(preblockDetail.run.status, "blocked");
  assert(String(preblockDetail.run.error).includes("budget exhausted"));
  assert.equal(preblockDetail.run.result?.reason, "budget-exhausted");
  assert.equal(catalogCalls(), catalogBefore);
  assert.equal(markerInvocations(), markerBeforePreblock);
  assert.equal(opencodeRunsFor(preblockRun.id), 0);
  assert.equal(
    preblockDetail.events.filter((event) => event.type === "model.attempt")
      .length,
    0,
  );
  assert(
    preblockDetail.events.some(
      (event) =>
        event.type === "budget.checked" &&
        event.data.outcome === "exhausted",
    ),
  );
  assert(
    preblockDetail.events.some((event) => event.type === "budget.blocked"),
  );
  assert(!existsSync(join(root, "runtime-budget", "runs", preblockRun.id)));
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM budget_reservations WHERE project_id = 'fixture-budget-preblock'`,
    ),
    "0",
  );
  budgetRunner.kill("SIGKILL");
  await wait(
    async () =>
      budgetRunner.exitCode !== null || budgetRunner.signalCode !== null,
  );
}
