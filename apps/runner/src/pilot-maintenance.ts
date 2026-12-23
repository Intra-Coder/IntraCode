import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface MaintenancePilotRunView {
  id: string;
  status?: string;
  error?: string | null;
  task?: string;
  prompt?: string;
  result?: Record<string, any> | null;
  fencingToken?: number;
  [key: string]: any;
}

export interface MaintenancePilotRunDetail {
  run: MaintenancePilotRunView;
  events: Array<{ type: string; data: Record<string, any> }>;
  offers?: Array<Record<string, any>>;
  capacityReservations?: Array<Record<string, any>>;
  [key: string]: any;
}

export interface MaintenancePilotContext {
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
  detail: (id: string) => Promise<MaintenancePilotRunDetail>;
  createdDatabases: string[];
  defaultRunDatabaseName: (runId: string) => string;
}

export async function runMaintenancePilot(
  ctx: MaintenancePilotContext,
): Promise<void> {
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

  const modelFast = models[0]!;
  const allowedModels = [`${models[0]}#low`, `${models[1]}#low`];
  const createRun = async (input: {
    projectId: string;
    task: "explore" | "retro" | "ratchet";
    ticketRef: string;
    prompt?: string;
    priority?: number;
  }) => {
    const created = await client.post<MaintenancePilotRunView>("/api/runs", {
      projectId: input.projectId,
      task: input.task,
      ticketRef: input.ticketRef,
      prompt: input.prompt ?? "maintenance pilot fixture work",
      priority: input.priority ?? 100,
      requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
    });
    createdDatabases.push(defaultRunDatabaseName(created.id));
    return created;
  };
  const createProject = async (
    id: string,
    profiles: string[],
    preferredProfiles: string[] = [],
  ) => {
    await client.post("/api/projects", {
      id,
      name: id,
      repoPath: join(root, "repo"),
      gitRemote: "local",
      policy: {
        autonomy: 1,
        allowedModels,
        allowedRunnerProfiles: profiles,
        preferredRunnerProfiles: preferredProfiles,
        maxConcurrentRuns: 1,
        maxAttempts: 2,
        maxAttemptCostUsd: 0.25,
      },
    });
  };
  const registerManualRunner = async (
    runnerId: string,
    profile: string,
    host: string,
  ) => {
    const workspaceRoot = join(root, "manual", runnerId);
    await client.post("/api/runners", {
      id: runnerId,
      name: runnerId,
      kind: "temporary",
      profile,
      host,
      workspaceRoot,
      capabilities: { tasks: ["explore", "retro", "ratchet"] },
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
      freeDiskMb: 150000,
      totalMemoryMb: 32768,
      availableMemoryMb: 16384,
      swapUsedMb: 0,
      cpuCount: 8,
      load1: 0,
      load5: 0,
      load15: 0,
      activeRuns: 0,
      measuredAt: new Date().toISOString(),
      reconciled: true,
    });
  };
  const heartbeat = async (runnerId: string, profile: string, host: string) => {
    const workspaceRoot = join(root, "manual", runnerId);
    await client.post("/api/runners/heartbeat", {
      id: runnerId,
      name: runnerId,
      kind: "temporary",
      host,
      workspaceRoot,
      totalDiskMb: 200000,
      freeDiskMb: 150000,
      totalMemoryMb: 32768,
      availableMemoryMb: 16384,
      swapUsedMb: 0,
      cpuCount: 8,
      load1: 0,
      load5: 0,
      load15: 0,
      activeRuns: 0,
      measuredAt: new Date().toISOString(),
      reconciled: true,
    });
  };
  const claim = async (runnerId: string) => {
    const claimed = await client.post<{
      run: MaintenancePilotRunView;
      offer: { id: string };
    } | null>("/api/runs/claim", { runnerId });
    return claimed;
  };
  const claimConfirm = async (
    expectedRunId: string,
    runnerId: string,
    profile: string,
    host: string,
  ) => {
    await heartbeat(runnerId, profile, host);
    const claimed = await claim(runnerId);
    assert(claimed, `expected claim for ${expectedRunId}`);
    assert.equal(claimed.run.id, expectedRunId);
    await heartbeat(runnerId, profile, host);
    const confirmed = await client.post<{
      run: MaintenancePilotRunView & { fencingToken: number };
    }>(`/api/offers/${claimed.offer.id}/confirm`, { runnerId });
    return confirmed.run;
  };
  const permit = async (
    runId: string,
    runnerId: string,
    fencingToken: number,
    attempted: string[] = [],
  ) =>
    client.post<Record<string, any>>(`/api/runs/${runId}/permit`, {
      runnerId,
      fencingToken,
      available: [modelFast],
      attempted,
    });
  const cancelRun = async (
    runId: string,
    runnerId: string,
    fencingToken: number,
  ) =>
    client.post<Record<string, any>>(`/api/runs/${runId}/status`, {
      runnerId,
      fencingToken,
      status: "cancelled",
      error: "maintenance pilot cleanup",
    });
  const runtimePath = (runId: string) =>
    join(root, "runtime", "runs", runId);
  const realMaintenanceRuntimePath = (runId: string) =>
    join(root, "runtime-maint-real", "runs", runId);
  const offersFor = (runId: string) =>
    client.get<Array<Record<string, any>>>(
      `/api/offers?runId=${encodeURIComponent(runId)}&state=all`,
    );
  const capacityReservationsFor = (runId: string) =>
    client.get<Array<Record<string, any>>>(
      `/api/capacity-reservations?runId=${encodeURIComponent(runId)}&state=all`,
    );
  const maintenanceOverview = (projectId?: string) =>
    client.get<{
      limits: Array<Record<string, any>>;
      blockedRuns: Array<Record<string, any>>;
      generatedAt: string;
    }>(
      `/api/maintenance${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
    );

  // Scenario A: dedicated budget/capacity are configured through CLI/API and a
  // real Runner admits Retro inside those limits without touching main budget.
  const projectA = "fixture-maint-dedicated";
  await createProject(projectA, ["maint-pilot-profile"]);
  await client.post("/api/budgets", {
    scope: "project",
    scopeId: projectA,
    limitUsd: 0.5,
  });
  const setCli = JSON.parse(
    cli(
      "maintenance",
      "set",
      "--project",
      projectA,
      "--budget-usd",
      "1",
      "--max-concurrent",
      "1",
      "--json",
    ),
  ) as Record<string, any>;
  assert.equal(setCli.projectId, projectA);
  assert.equal(setCli.budget?.limitUsd, 1);
  assert.equal(setCli.capacity?.maxConcurrentRuns, 1);
  assert.equal(setCli.allowed, true);
  const showCli = cli("maintenance", "show", projectA);
  assert(showCli.includes(`Manutenção ${projectA}`));
  assert(showCli.includes("$1"));
  assert(showCli.includes("0/1"));
  assert(showCli.includes("admissão permitida"));
  const listCli = cli("maintenance", "--project", projectA);
  assert(listCli.includes(projectA));
  const statusCli = cli("status");
  assert(statusCli.includes(`Manutenção ${projectA}`));
  const statusApi = await client.get<Record<string, any>>("/api/status");
  assert(
    statusApi.maintenance.limits.some(
      (entry: Record<string, any>) =>
        entry.projectId === projectA && entry.allowed === true,
    ),
  );
  const psqlLimits = psqlValue(
    `SELECT count(*) FROM maintenance_capacity_limits WHERE project_id = ${sqlLiteral(projectA)} AND max_concurrent_runs = 1`,
  );
  assert.equal(Number(psqlLimits), 1);

  const realRunner = start("runner", {
    FACTORY_RUNNER_ID: "maint-real-runner",
    FACTORY_RUNNER_NAME: "Maintenance Real Runner",
    FACTORY_RUNNER_PROFILE: "maint-pilot-profile",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_HOST: "maint-real-host",
    FACTORY_RUNNER_WORKSPACE_ROOT: join(root, "runtime-maint-real"),
    FACTORY_LOCK_PORT: String(lockPort),
    FACTORY_RECONCILE_MS: "600000",
    FACTORY_OPENCODE_TIMEOUT_MS: "10000",
  });
  extraRunners.push(realRunner);
  await wait(async () => {
    const runners = await client.get<
      Array<{
        id: string;
        health?: { status?: string };
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const entry = runners.find((runner) => runner.id === "maint-real-runner");
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired !== true
    );
  });
  const retro = await createRun({
    projectId: projectA,
    task: "retro",
    ticketRef: "MAINT-RETRO-OK",
    prompt: "maintenance retrospective sample",
    priority: 100,
  });
  await wait(async () => {
    const current = await detail(retro.id);
    return current.run.status === "succeeded";
  });
  const retroDetail = await detail(retro.id);
  assert.equal(retroDetail.run.status, "succeeded");
  assert(
    retroDetail.events.some(
      (event) => event.type === "budget.reserved",
    ),
  );
  const reservedEvent = retroDetail.events.find(
    (event) => event.type === "budget.reserved",
  );
  assert(
    Array.isArray(reservedEvent?.data.scopes) &&
      reservedEvent!.data.scopes.every((scope: any) => scope.scope === "maintenance"),
  );
  assert(
    !retroDetail.events.some(
      (event) =>
        event.type === "maintenance.blocked" || event.type === "budget.blocked",
    ),
  );
  const projectBudgetA = await client.get<Record<string, any>>(
    `/api/budgets/project/${projectA}`,
  );
  assert.equal(projectBudgetA.reservedUsd, 0);
  assert.equal(projectBudgetA.reservations.length, 0);
  const maintenanceBudgetA = await client.get<Record<string, any>>(
    `/api/budgets/maintenance/${projectA}`,
  );
  assert.equal(maintenanceBudgetA.reservations.length, 1);
  assert(
    maintenanceBudgetA.reservations[0].scopes.every(
      (scope: any) => scope.scope === "maintenance",
    ),
  );
  await wait(async () => !existsSync(realMaintenanceRuntimePath(retro.id)));

  // Scenario B: maintenance capacity is dedicated and exhausted, blocks a new
  // maintenance Run at admission without offer/capacity/runtime, while main
  // Explore still runs within its own project budget/concurrency.
  const projectB = "fixture-maint-capacity";
  await createProject(
    projectB,
    ["maint-b-profile-1", "maint-b-profile-2"],
    ["maint-b-profile-2"],
  );
  await client.post("/api/budgets", {
    scope: "project",
    scopeId: projectB,
    limitUsd: 0.5,
  });
  await client.post("/api/maintenance/limits", {
    projectId: projectB,
    budgetUsd: 1,
    maxConcurrentRuns: 1,
  });
  const runnerB1 = "maint-b-runner-1";
  const profileB1 = "maint-b-profile-1";
  const hostB1 = "maint-b-host-1";
  await registerManualRunner(runnerB1, profileB1, hostB1);
  const activeRetro = await createRun({
    projectId: projectB,
    task: "retro",
    ticketRef: "MAINT-B-ACTIVE",
    priority: 100,
  });
  const activeConfirmed = await claimConfirm(
    activeRetro.id,
    runnerB1,
    profileB1,
    hostB1,
  );
  const activePermit = await permit(
    activeRetro.id,
    runnerB1,
    activeConfirmed.fencingToken,
  );
  assert(activePermit.candidate, "expected maintenance attempt admitted");
  assert.equal(activePermit.attempt, 1);
  const activeBudget = await client.get<Record<string, any>>(
    `/api/budgets/maintenance/${projectB}`,
  );
  assert.equal(activeBudget.reservedUsd, 0.25);
  const activeProjectBudget = await client.get<Record<string, any>>(
    `/api/budgets/project/${projectB}`,
  );
  assert.equal(activeProjectBudget.reservedUsd, 0);

  const runnerB2 = "maint-b-runner-2";
  const profileB2 = "maint-b-profile-2";
  const hostB2 = "maint-b-host-2";
  await registerManualRunner(runnerB2, profileB2, hostB2);
  const roomSecret = "maintenance-capacity-secret-52";
  const capacityBlocked = await createRun({
    projectId: projectB,
    task: "retro",
    ticketRef: "MAINT-B-CAPACITY-BLOCKED",
    prompt: roomSecret,
    priority: 99,
  });
  await heartbeat(runnerB2, profileB2, hostB2);
  const capacityClaim = await claim(runnerB2);
  assert.equal(capacityClaim, null);
  const capacityDetail = await detail(capacityBlocked.id);
  assert.equal(capacityDetail.run.status, "blocked");
  assert.equal(
    capacityDetail.run.result?.reason,
    "maintenance-capacity-exhausted",
  );
  assert(String(capacityDetail.run.error).includes("maintenance capacity"));
  assert(
    capacityDetail.events.some(
      (event) =>
        event.type === "maintenance.blocked" &&
        event.data.reason === "maintenance-capacity-exhausted",
    ),
  );
  assert(
    capacityDetail.events.some((event) => event.type === "run.blocked"),
  );
  assert.equal((await offersFor(capacityBlocked.id)).length, 0);
  assert.equal(
    (await capacityReservationsFor(capacityBlocked.id)).length,
    0,
  );
  assert.equal(existsSync(runtimePath(capacityBlocked.id)), false);
  assert.equal(existsSync(realMaintenanceRuntimePath(capacityBlocked.id)), false);
  const capacityOverview = await maintenanceOverview(projectB);
  const limitB = capacityOverview.limits.find(
    (entry) => entry.projectId === projectB,
  );
  assert.equal(limitB?.reason, "maintenance-capacity-exhausted");
  assert.equal(limitB?.capacity?.activeRuns, 1);
  assert.equal(limitB?.capacity?.maxConcurrentRuns, 1);
  assert(
    capacityOverview.blockedRuns.some(
      (entry) =>
        entry.id === capacityBlocked.id &&
        entry.reason === "maintenance-capacity-exhausted",
    ),
  );
  assert(!JSON.stringify(capacityDetail.events).includes(roomSecret));
  assert(!JSON.stringify(capacityOverview).includes(roomSecret));
  const capacityCli = cli("maintenance", "--project", projectB);
  assert(capacityCli.includes("maintenance-capacity-exhausted"));
  assert(capacityCli.includes(capacityBlocked.id.slice(0, 8)));

  const mainRun = await createRun({
    projectId: projectB,
    task: "explore",
    ticketRef: "MAINT-B-MAIN-OK",
    priority: 98,
  });
  const mainConfirmed = await claimConfirm(
    mainRun.id,
    runnerB2,
    profileB2,
    hostB2,
  );
  const mainPermit = await permit(
    mainRun.id,
    runnerB2,
    mainConfirmed.fencingToken,
  );
  assert(mainPermit.candidate, "main Explore must stay eligible");
  const projectBudgetB = await client.get<Record<string, any>>(
    `/api/budgets/project/${projectB}`,
  );
  assert.equal(projectBudgetB.reservedUsd, 0.25);
  const maintenanceBudgetB = await client.get<Record<string, any>>(
    `/api/budgets/maintenance/${projectB}`,
  );
  assert.equal(maintenanceBudgetB.reservedUsd, 0.25);
  assert.equal(maintenanceBudgetB.reservations.length, 1);
  await cancelRun(mainRun.id, runnerB2, mainConfirmed.fencingToken);
  await cancelRun(activeRetro.id, runnerB1, activeConfirmed.fencingToken);

  // Scenario C: dedicated maintenance budget is exhausted by maintenance
  // usage and blocks a new Retro at admission, while main Explore still uses
  // the main project budget and never consumes the maintenance lane.
  const projectC = "fixture-maint-budget";
  await createProject(
    projectC,
    ["maint-c-profile-1", "maint-c-profile-2"],
    ["maint-c-profile-2"],
  );
  await client.post("/api/budgets", {
    scope: "project",
    scopeId: projectC,
    limitUsd: 1,
  });
  await client.post("/api/maintenance/limits", {
    projectId: projectC,
    budgetUsd: 0.25,
    maxConcurrentRuns: 4,
  });
  const runnerC1 = "maint-c-runner-1";
  const profileC1 = "maint-c-profile-1";
  const hostC1 = "maint-c-host-1";
  await registerManualRunner(runnerC1, profileC1, hostC1);
  const spendRetro = await createRun({
    projectId: projectC,
    task: "retro",
    ticketRef: "MAINT-C-SPEND",
    priority: 100,
  });
  const spendConfirmed = await claimConfirm(
    spendRetro.id,
    runnerC1,
    profileC1,
    hostC1,
  );
  const spendPermit = await permit(
    spendRetro.id,
    runnerC1,
    spendConfirmed.fencingToken,
  );
  assert(spendPermit.candidate);
  const spentBudget = await client.get<Record<string, any>>(
    `/api/budgets/maintenance/${projectC}`,
  );
  assert.equal(spentBudget.reservedUsd, 0.25);
  assert.equal(spentBudget.remainingUsd, 0);

  const runnerC2 = "maint-c-runner-2";
  const profileC2 = "maint-c-profile-2";
  const hostC2 = "maint-c-host-2";
  await registerManualRunner(runnerC2, profileC2, hostC2);
  const budgetSecret = "maintenance-budget-secret-52";
  const budgetBlocked = await createRun({
    projectId: projectC,
    task: "retro",
    ticketRef: "MAINT-C-BUDGET-BLOCKED",
    prompt: budgetSecret,
    priority: 99,
  });
  await heartbeat(runnerC2, profileC2, hostC2);
  assert.equal(await claim(runnerC2), null);
  const budgetDetail = await detail(budgetBlocked.id);
  assert.equal(budgetDetail.run.status, "blocked");
  assert.equal(
    budgetDetail.run.result?.reason,
    "maintenance-budget-exhausted",
  );
  assert(String(budgetDetail.run.error).includes("maintenance budget"));
  assert(
    budgetDetail.events.some(
      (event) =>
        event.type === "maintenance.blocked" &&
        event.data.reason === "maintenance-budget-exhausted",
    ),
  );
  assert.equal((await offersFor(budgetBlocked.id)).length, 0);
  assert.equal(
    (await capacityReservationsFor(budgetBlocked.id)).length,
    0,
  );
  assert.equal(existsSync(runtimePath(budgetBlocked.id)), false);
  assert.equal(existsSync(realMaintenanceRuntimePath(budgetBlocked.id)), false);
  const budgetOverview = await maintenanceOverview(projectC);
  assert(
    budgetOverview.blockedRuns.some(
      (entry) =>
        entry.id === budgetBlocked.id &&
        entry.reason === "maintenance-budget-exhausted",
    ),
  );
  assert(!JSON.stringify(budgetDetail.events).includes(budgetSecret));
  assert(!JSON.stringify(budgetOverview).includes(budgetSecret));
  const budgetCli = cli("maintenance", "show", projectC);
  assert(budgetCli.includes("maintenance-budget-exhausted"));
  assert(budgetCli.includes(budgetBlocked.id.slice(0, 8)));

  const mainRunC = await createRun({
    projectId: projectC,
    task: "explore",
    ticketRef: "MAINT-C-MAIN-OK",
    priority: 98,
  });
  const mainConfirmedC = await claimConfirm(
    mainRunC.id,
    runnerC2,
    profileC2,
    hostC2,
  );
  const mainPermitC = await permit(
    mainRunC.id,
    runnerC2,
    mainConfirmedC.fencingToken,
  );
  assert(mainPermitC.candidate, "main Explore must ignore maintenance exhaustion");
  const projectBudgetC = await client.get<Record<string, any>>(
    `/api/budgets/project/${projectC}`,
  );
  assert.equal(projectBudgetC.reservedUsd, 0.25);
  const maintenanceBudgetC = await client.get<Record<string, any>>(
    `/api/budgets/maintenance/${projectC}`,
  );
  assert.equal(maintenanceBudgetC.reservedUsd, 0.25);
  assert.equal(maintenanceBudgetC.reservations.length, 1);
  await cancelRun(mainRunC.id, runnerC2, mainConfirmedC.fencingToken);
  await cancelRun(spendRetro.id, runnerC1, spendConfirmed.fencingToken);

  const eventsAudit = psqlValue(
    `SELECT count(*) FROM events WHERE type = 'maintenance.configured' AND data->>'projectId' IN (${sqlLiteral(projectA)}, ${sqlLiteral(projectB)}, ${sqlLiteral(projectC)})`,
  );
  assert(Number(eventsAudit) >= 3);
  realRunner.kill("SIGKILL");
  await wait(
    async () =>
      realRunner.exitCode !== null || realRunner.signalCode !== null,
  );
}
