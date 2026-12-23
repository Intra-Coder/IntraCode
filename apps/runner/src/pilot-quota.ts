import assert from "node:assert/strict";
import { join } from "node:path";

export interface QuotaPilotRunView {
  id: string;
  status?: string;
  error?: string | null;
  result?: Record<string, any> | null;
  quotaReservations?: Array<Record<string, any>>;
  [key: string]: any;
}

export interface QuotaPilotRunDetail {
  run: QuotaPilotRunView;
  events: Array<{ type: string; data: Record<string, any> }>;
  quotaReservations?: Array<Record<string, any>>;
  [key: string]: any;
}

export interface QuotaPilotContext {
  root: string;
  url: string;
  lockPort: number;
  models: string[];
  client: {
    get<T>(path: string): Promise<T>;
    post<T>(path: string, body: unknown): Promise<T>;
  };
  cli: (command: string, ...rest: string[]) => string;
  psql: (statement: string) => unknown;
  psqlValue: (statement: string) => string;
  sqlLiteral: (value: string) => string;
  wait: (check: () => Promise<boolean>) => Promise<void>;
  start: (name: string, overrides: Record<string, string>) => any;
  extraRunners: any[];
  detail: (id: string) => Promise<QuotaPilotRunDetail>;
  createdDatabases: string[];
  defaultRunDatabaseName: (runId: string) => string;
}

export async function runQuotaPilot(ctx: QuotaPilotContext): Promise<void> {
  const {
    root,
    url,
    models,
    client,
    cli,
    psql,
    psqlValue,
    sqlLiteral,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  } = ctx;

  const createRun = async (
    projectId: string,
    ticketRef: string,
    prompt: string,
    extra: { priority?: number } = {},
  ) => {
    const created = await client.post<QuotaPilotRunView>("/api/runs", {
      projectId,
      task: "explore",
      ticketRef,
      prompt,
      requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
      ...(extra.priority !== undefined ? { priority: extra.priority } : {}),
    });
    createdDatabases.push(defaultRunDatabaseName(created.id));
    return created;
  };

  const manualHeartbeat = async (
    runnerId: string,
    profile: string,
    host: string,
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
    runnerId: string,
    profile: string,
    host: string,
  ) => {
    await manualHeartbeat(runnerId, profile, host);
    const claimed = await client.post<{
      run: QuotaPilotRunView;
      offer: { id: string };
    } | null>("/api/runs/claim", { runnerId });
    if (!claimed) {
      const runRow = psqlValue(
        `SELECT id || '|' || status || '|' || priority || '|' || coalesce(assigned_runner, '-') || '|' || project_id FROM runs WHERE id = ${sqlLiteral(expectedRunId)}`,
      );
      const queue = psqlValue(
        `SELECT id || '|' || project_id || '|' || task || '|' || priority || '|' || status FROM runs WHERE status = 'queued' ORDER BY priority DESC, created_at ASC LIMIT 10`,
      );
      const runnerRow = psqlValue(
        `SELECT id || '|' || profile || '|' || coalesce(last_seen::text, '-') || '|' || reconciliation_required || '|' || coalesce(capacity_stage, '-') || '|' || capabilities::text FROM runners WHERE id = ${sqlLiteral(runnerId)}`,
      );
      const reservations = psqlValue(
        `SELECT coalesce(string_agg(id || '|' || state || '|' || project_id || '|' || expires_at::text, '; '), '') FROM capacity_reservations WHERE runner_id = ${sqlLiteral(runnerId)} AND state IN ('active', 'pending')`,
      );
      throw new Error(
        `expected claim for ${expectedRunId}: run=${runRow} queue=${queue} runner=${runnerRow} reservations=${reservations}`,
      );
    }
    assert.equal(claimed.run.id, expectedRunId);
    await manualHeartbeat(runnerId, profile, host);
    const confirmed = await client.post<{
      run: QuotaPilotRunView & { fencingToken: number };
    }>(`/api/offers/${claimed.offer.id}/confirm`, { runnerId });
    return confirmed.run;
  };
  const rawPermit = async (
    runId: string,
    fencingToken: number,
    available: string[],
    attempted: string[],
    runnerId: string,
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
  const rawConfirm = async (
    runId: string,
    fencingToken: number,
    runnerId: string,
  ) => {
    const response = await fetch(`${url}/api/runs/${runId}/permit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ runnerId, fencingToken, confirm: true }),
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, any> | null,
    };
  };
  const cancelRun = async (
    runId: string,
    fencingToken: number,
    runnerId: string,
  ) => {
    await client.post(`/api/runs/${runId}/status`, {
      runnerId,
      fencingToken,
      status: "cancelled",
      error: "quota pilot cleanup",
    });
  };
  const quotaDetail = async (
    provider: string,
    account: string,
    model: string,
    window: string,
  ) =>
    client.get<Record<string, any>>(
      `/api/quotas/${encodeURIComponent(provider)}/${encodeURIComponent(account)}/${encodeURIComponent(model)}/${encodeURIComponent(window)}`,
    );
  const makeProject = async (
    id: string,
    policy: Record<string, unknown>,
  ) => {
    await client.post("/api/projects", {
      id,
      name: id,
      repoPath: join(root, "repo"),
      gitRemote: "local",
      policy,
    });
  };

  // Scenario A: a quota is shared across two Runners/machines. Runner A spends
  // the last unit of the opencode-go quota; Runner B recognizes the exhaustion
  // through the same Orchestrator/PostgreSQL and selects the authorized
  // alternative provider without repeating opencode-go.
  const runnerA = "quota-wip-runner-a";
  const runnerB = "quota-wip-runner-b";
  const profileA = "quota-wip-profile-a";
  const profileB = "quota-wip-profile-b";
  const hostA = "quota-wip-host-a";
  const hostB = "quota-wip-host-b";
  const modelFast = models[0]!.split("/")[1]!;
  const modelFlash = models[1]!.split("/")[1]!;
  const quotaCli = JSON.parse(
    cli(
      "quota",
      "set",
      "--provider",
      "opencode-go",
      "--account",
      "quota-shared",
      "--model",
      modelFast,
      "--window",
      "hour",
      "--limit-units",
      "1",
      "--json",
    ),
  ) as Record<string, any>;
  assert.equal(quotaCli.provider, "opencode-go");
  assert.equal(quotaCli.account, "quota-shared");
  assert.equal(quotaCli.model, modelFast);
  assert.equal(quotaCli.window, "hour");
  assert.equal(quotaCli.limitUnits, 1);
  assert.equal(quotaCli.usedUnits, 0);
  assert.equal(quotaCli.remainingUnits, 1);
  assert(quotaCli.windowStartedAt);
  assert(quotaCli.windowResetsAt);
  const quotaListCli = JSON.parse(
    cli("quotas", "--provider", "opencode-go", "--account", "quota-shared", "--json"),
  ) as Array<Record<string, any>>;
  assert.equal(quotaListCli.length, 1);
  assert.equal(quotaListCli[0]?.window, "hour");

  const alternativeModels = [`${models[0]}#low`, "quota-alt-provider/model-z#low"];
  await makeProject("fixture-quota-alt-a", {
    autonomy: 0,
    allowedModels: alternativeModels,
    allowedRunnerProfiles: [profileA],
    maxConcurrentRuns: 4,
    maxAttempts: 2,
    maxAttemptCostUsd: 0.5,
  });
  await makeProject("fixture-quota-alt-b", {
    autonomy: 0,
    allowedModels: alternativeModels,
    allowedRunnerProfiles: [profileB],
    maxConcurrentRuns: 4,
    maxAttempts: 2,
    maxAttemptCostUsd: 0.5,
  });
  const runA = await createRun("fixture-quota-alt-a", "QUOTA-SHARED-A", "read");
  const confirmedA = await claimAndConfirm(
    runA.id,
    runnerA,
    profileA,
    hostA,
  );
  const availableA = [models[0], "quota-alt-provider/model-z"];
  const permitA = await rawPermit(
    runA.id,
    confirmedA.fencingToken,
    availableA,
    [],
    runnerA,
  );
  assert.equal(permitA.status, 200);
  assert(permitA.body?.candidate);
  assert.equal(permitA.body!.candidate.provider, "opencode-go");
  const quotaAfterA = await quotaDetail(
    "opencode-go",
    "quota-shared",
    modelFast,
    "hour",
  );
  assert.equal(quotaAfterA.usedUnits, 1);
  assert.equal(quotaAfterA.remainingUnits, 0);
  assert.equal(quotaAfterA.reservations.length, 1);
  assert.equal(quotaAfterA.reservations[0].runId, runA.id);
  assert.equal(quotaAfterA.reservations[0].attempt, 1);
  assert.equal(quotaAfterA.reservations[0].units, 1);
  assert.equal(quotaAfterA.reservations[0].debits.length, 1);

  const secretPrompt = "quota-prompt-secret-789";
  const runB = await createRun(
    "fixture-quota-alt-b",
    "QUOTA-SHARED-B",
    `read\n\n${secretPrompt}`,
  );
  const confirmedB = await claimAndConfirm(
    runB.id,
    runnerB,
    profileB,
    hostB,
  );
  const permitB = await rawPermit(
    runB.id,
    confirmedB.fencingToken,
    availableA,
    [],
    runnerB,
  );
  assert.equal(permitB.status, 200);
  assert(permitB.body?.candidate);
  assert.equal(permitB.body!.candidate.provider, "quota-alt-provider");
  assert.equal(permitB.body!.candidate.model, "model-z");
  assert(
    (permitB.body!.selection.rejected as Array<Record<string, any>>).some(
      (entry) =>
        entry.provider === "opencode-go" &&
        (entry.reasons as string[]).some((reason) =>
          reason.includes("quota exhausted"),
        ),
    ),
  );
  const quotaAfterB = await quotaDetail(
    "opencode-go",
    "quota-shared",
    modelFast,
    "hour",
  );
  assert.equal(quotaAfterB.usedUnits, 1);
  assert.equal(quotaAfterB.reservations.length, 1);
  const detailB = await detail(runB.id);
  assert.equal(detailB.run.status, "running");
  assert(
    detailB.events.some(
      (event) =>
        event.type === "selection.decided" &&
        event.data.outcome === "selected" &&
        event.data.choice?.provider === "quota-alt-provider",
    ),
  );
  assert.equal(
    detailB.events.filter((event) => event.type === "quota.reserved").length,
    0,
  );
  const showCli = cli(
    "quota",
    "show",
    "opencode-go",
    "quota-shared",
    modelFast,
    "hour",
  );
  assert(showCli.includes("Cota provider:opencode-go"));
  assert(showCli.includes("conta:quota-shared"));
  assert(showCli.includes("usado 1/1"));
  assert(showCli.includes("Consumo (1):"));
  assert(showCli.includes(`run=${runA.id}`));
  const showJson = JSON.parse(
    cli(
      "quota",
      "show",
      "opencode-go",
      "quota-shared",
      modelFast,
      "hour",
      "--json",
    ),
  ) as Record<string, any>;
  assert.equal(showJson.reservations?.length, 1);
  const runShowA = cli("run", "show", runA.id);
  assert(runShowA.includes("Consumo de cotas (1):"));
  assert(
    JSON.stringify(detailB.events).indexOf(secretPrompt) === -1,
  );
  await cancelRun(runA.id, confirmedA.fencingToken, runnerA);
  await cancelRun(runB.id, confirmedB.fencingToken, runnerB);

  // Scenario B: with no authorized alternative, the second Runner blocks with
  // quota-exhausted and no new attempt; after the deterministic window resets,
  // the same Runner can spend the quota again.
  const blockQuota = await client.post<Record<string, any>>("/api/quotas", {
    provider: "opencode-go",
    account: "quota-block",
    model: modelFlash,
    window: "hour",
    limitUnits: 1,
  });
  assert.equal(blockQuota.usedUnits, 0);
  await makeProject("fixture-quota-block-a", {
    autonomy: 0,
    allowedModels: [`${models[1]}#low`],
    allowedRunnerProfiles: [profileA],
    maxConcurrentRuns: 4,
    maxAttempts: 2,
    maxAttemptCostUsd: 0.5,
  });
  await makeProject("fixture-quota-block-b", {
    autonomy: 0,
    allowedModels: [`${models[1]}#low`],
    allowedRunnerProfiles: [profileB],
    maxConcurrentRuns: 4,
    maxAttempts: 2,
    maxAttemptCostUsd: 0.5,
  });
  const runC = await createRun("fixture-quota-block-a", "QUOTA-BLOCK-A", "read");
  const confirmedC = await claimAndConfirm(
    runC.id,
    runnerA,
    profileA,
    hostA,
  );
  const permitC = await rawPermit(
    runC.id,
    confirmedC.fencingToken,
    [models[1]],
    [],
    runnerA,
  );
  assert.equal(permitC.status, 200);
  assert(permitC.body?.candidate);
  await cancelRun(runC.id, confirmedC.fencingToken, runnerA);

  const blockSecret = "quota-block-secret-456";
  const runD = await createRun(
    "fixture-quota-block-b",
    "QUOTA-BLOCK-B",
    `read\n\n${blockSecret}`,
  );
  const confirmedD = await claimAndConfirm(
    runD.id,
    runnerB,
    profileB,
    hostB,
  );
  const permitD = await rawPermit(
    runD.id,
    confirmedD.fencingToken,
    [models[1]],
    [],
    runnerB,
  );
  assert.equal(permitD.status, 200);
  assert.equal(permitD.body?.blocked, true);
  assert.equal(permitD.body?.reason, "quota-exhausted");
  assert(String(permitD.body?.error).includes("quota exhausted"));
  assert.equal(permitD.body?.selection?.choice, null);
  assert(permitD.body?.quota?.entries?.length >= 1);
  const detailD = await detail(runD.id);
  assert.equal(detailD.run.status, "blocked");
  assert(String(detailD.run.error).includes("quota exhausted"));
  assert.equal(detailD.run.result?.reason, "quota-exhausted");
  assert.equal(
    detailD.events.filter((event) => event.type === "model.attempt").length,
    0,
  );
  assert(
    detailD.events.some(
      (event) =>
        event.type === "quota.blocked" &&
        event.data.reason === "quota-exhausted",
    ),
  );
  assert.equal(
    detailD.events.filter((event) => event.type === "quota.reserved").length,
    0,
  );
  assert(!JSON.stringify(detailD.events).includes(blockSecret));
  assert.equal(
    psqlValue(
      `SELECT used_units FROM quotas WHERE provider = 'opencode-go' AND account = 'quota-block' AND model = ${sqlLiteral(modelFlash)} AND quota_window = 'hour'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM quota_reservations WHERE project_id = 'fixture-quota-block-b'`,
    ),
    "0",
  );

  psql(
    `UPDATE quotas SET window_started_at = now() - interval '2 hours', window_resets_at = now() - interval '1 hour' WHERE provider = 'opencode-go' AND account = 'quota-block' AND model = ${sqlLiteral(modelFlash)} AND quota_window = 'hour'`,
  );
  const quotaAfterResetRead = await quotaDetail(
    "opencode-go",
    "quota-block",
    modelFlash,
    "hour",
  );
  assert.equal(quotaAfterResetRead.usedUnits, 0);
  assert.equal(quotaAfterResetRead.remainingUnits, 1);
  const runE = await createRun("fixture-quota-block-b", "QUOTA-RESET", "read");
  const confirmedE = await claimAndConfirm(
    runE.id,
    runnerB,
    profileB,
    hostB,
  );
  const permitE = await rawPermit(
    runE.id,
    confirmedE.fencingToken,
    [models[1]],
    [],
    runnerB,
  );
  assert.equal(permitE.status, 200);
  assert(permitE.body?.candidate);
  const quotaAfterReset = await quotaDetail(
    "opencode-go",
    "quota-block",
    modelFlash,
    "hour",
  );
  assert.equal(quotaAfterReset.usedUnits, 1);
  assert.equal(quotaAfterReset.remainingUnits, 0);
  assert.equal(quotaAfterReset.reservations.length, 2);
  assert.equal(
    quotaAfterReset.reservations[1].debits[0].usedBeforeUnits,
    0,
  );
  assert.equal(
    quotaAfterReset.reservations[1].debits[0].usedAfterUnits,
    1,
  );
  assert.equal(
    quotaAfterReset.reservations[1].debits[0].windowStartedAt,
    quotaAfterReset.windowStartedAt,
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM quota_reservations WHERE run_id = ${sqlLiteral(runE.id)}`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT window_started_at > now() - interval '61 minutes' FROM quotas WHERE provider = 'opencode-go' AND account = 'quota-block' AND model = ${sqlLiteral(modelFlash)} AND quota_window = 'hour'`,
    ),
    "t",
  );
  await cancelRun(runE.id, confirmedE.fencingToken, runnerB);

  // Scenario C: two Runners confirm two Runs and race for the last quota unit
  // in PostgreSQL. Only one reservation/attempt advances.
  const raceProfile = "quota-race-profile";
  const raceRunnerA = "quota-race-runner-a";
  const raceRunnerB = "quota-race-runner-b";
  await makeProject("fixture-quota-race", {
    autonomy: 0,
    allowedModels: ["quota-race-provider/model-race#low"],
    allowedRunnerProfiles: [raceProfile],
    maxConcurrentRuns: 4,
    maxAttempts: 2,
    maxAttemptCostUsd: 0.5,
  });
  await client.post("/api/quotas", {
    provider: "quota-race-provider",
    account: "quota-race",
    model: "model-race",
    window: "hour",
    limitUnits: 1,
  });
  const raceA = await createRun("fixture-quota-race", "QUOTA-RACE-A", "read", {
    priority: 1000,
  });
  const raceB = await createRun("fixture-quota-race", "QUOTA-RACE-B", "read", {
    priority: 900,
  });
  const confirmedRaceA = await claimAndConfirm(
    raceA.id,
    raceRunnerA,
    raceProfile,
    "quota-race-host-a",
  );
  await manualHeartbeat(raceRunnerA, raceProfile, "quota-race-host-a", {
    freeDiskMb: 100,
  });
  const confirmedRaceB = await claimAndConfirm(
    raceB.id,
    raceRunnerB,
    raceProfile,
    "quota-race-host-b",
  );
  const raceResults = await Promise.all([
    rawPermit(
      raceA.id,
      confirmedRaceA.fencingToken,
      ["quota-race-provider/model-race"],
      [],
      raceRunnerA,
    ),
    rawPermit(
      raceB.id,
      confirmedRaceB.fencingToken,
      ["quota-race-provider/model-race"],
      [],
      raceRunnerB,
    ),
  ]);
  for (const result of raceResults) assert.equal(result.status, 200);
  const raceWinners = raceResults.filter((result) => result.body?.candidate);
  const raceBlocked = raceResults.filter(
    (result) => result.body?.blocked === true,
  );
  assert.equal(raceWinners.length, 1);
  assert.equal(raceBlocked.length, 1);
  assert.equal(raceBlocked[0]!.body!.reason, "quota-exhausted");
  const winnerRunId = raceResults[0]!.body?.candidate ? raceA.id : raceB.id;
  const blockedRunId = winnerRunId === raceA.id ? raceB.id : raceA.id;
  assert.equal(
    psqlValue(
      `SELECT used_units FROM quotas WHERE provider = 'quota-race-provider' AND account = 'quota-race' AND model = 'model-race' AND quota_window = 'hour'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM quota_reservations WHERE project_id = 'fixture-quota-race'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM quota_debits WHERE provider = 'quota-race-provider' AND account = 'quota-race' AND model = 'model-race' AND quota_window = 'hour'`,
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
  assert.equal(blockedDetail.run.result?.reason, "quota-exhausted");
  assert.equal(
    blockedDetail.events.filter((event) => event.type === "model.attempt")
      .length,
    0,
  );
  assert(
    blockedDetail.events.some((event) => event.type === "quota.blocked"),
  );
  assert.equal(
    psqlValue(
      `SELECT bool_and(used_units <= limit_units) FROM quotas WHERE provider = 'quota-race-provider'`,
    ),
    "t",
  );
  await cancelRun(
    winnerRunId,
    winnerRunId === raceA.id
      ? confirmedRaceA.fencingToken
      : confirmedRaceB.fencingToken,
    winnerRunId === raceA.id ? raceRunnerA : raceRunnerB,
  );

  // Scenario D: a Run whose only authorized model is under an exhausted quota
  // is blocked at permit confirmation before any attempt or reservation, with
  // an auditable impediment and no prompt secret in events.
  await makeProject("fixture-quota-preblock", {
    autonomy: 0,
    allowedModels: ["quota-preblock-provider/model-preblock#low"],
    allowedRunnerProfiles: [profileB],
    maxConcurrentRuns: 2,
    maxAttempts: 1,
    maxAttemptCostUsd: 0.1,
  });
  await client.post("/api/quotas", {
    provider: "quota-preblock-provider",
    account: "quota-preblock",
    model: "model-preblock",
    window: "hour",
    limitUnits: 0,
  });
  const preblockSecret = "quota-preblock-secret-321";
  const preblockRun = await createRun(
    "fixture-quota-preblock",
    "QUOTA-PREBLOCK",
    `read\n\n${preblockSecret}`,
  );
  const confirmedPreblock = await claimAndConfirm(
    preblockRun.id,
    runnerB,
    profileB,
    hostB,
  );
  await manualHeartbeat(runnerB, profileB, hostB);
  const preblockPermit = await rawConfirm(
    preblockRun.id,
    confirmedPreblock.fencingToken,
    runnerB,
  );
  assert.equal(preblockPermit.status, 200);
  assert.equal(preblockPermit.body?.blocked, true);
  assert.equal(preblockPermit.body?.reason, "quota-exhausted");
  assert(String(preblockPermit.body?.error).includes("quota exhausted"));
  assert(preblockPermit.body?.quota?.entries?.length >= 1);
  const preblockDetail = await detail(preblockRun.id);
  assert.equal(preblockDetail.run.status, "blocked");
  assert(String(preblockDetail.run.error).includes("quota exhausted"));
  assert.equal(preblockDetail.run.result?.reason, "quota-exhausted");
  assert.equal(
    preblockDetail.events.filter((event) => event.type === "model.attempt")
      .length,
    0,
  );
  assert(
    preblockDetail.events.some(
      (event) =>
        event.type === "quota.checked" && event.data.outcome === "exhausted",
    ),
  );
  assert(
    preblockDetail.events.some((event) => event.type === "quota.blocked"),
  );
  assert.equal(
    preblockDetail.events.filter((event) => event.type === "quota.reserved")
      .length,
    0,
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM quota_reservations WHERE project_id = 'fixture-quota-preblock'`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT used_units FROM quotas WHERE provider = 'quota-preblock-provider' AND account = 'quota-preblock' AND model = 'model-preblock' AND quota_window = 'hour'`,
    ),
    "0",
  );
  assert(!JSON.stringify(preblockDetail.events).includes(preblockSecret));
  const quotaEvents = await client.get<Array<Record<string, any>>>(
    `/api/events?runId=${preblockRun.id}&types=quota.configured,quota.checked,quota.reserved,quota.blocked&limit=100`,
  );
  assert(quotaEvents.some((event) => event.type === "quota.checked"));
  assert(quotaEvents.some((event) => event.type === "quota.blocked"));
  assert(!JSON.stringify(quotaEvents).includes(preblockSecret));
  // Fixture isolation: remove fixture-created global quota state so later
  // pilot scenarios reusing opencode-go provider/models are not blocked by
  // exhausted fixture quotas, and no quota history leaks between suites.
  const fixtureQuotaPredicate = `(provider = 'opencode-go' AND account IN ('quota-shared', 'quota-block'))
    OR (provider = 'quota-race-provider' AND account = 'quota-race')
    OR (provider = 'quota-preblock-provider' AND account = 'quota-preblock')`;
  psql(`DELETE FROM quotas WHERE ${fixtureQuotaPredicate}`);
  assert.equal(
    psqlValue(`SELECT count(*) FROM quotas WHERE ${fixtureQuotaPredicate}`),
    "0",
  );
  const fixtureQuotaProjects = [
    "fixture-quota-alt-a",
    "fixture-quota-alt-b",
    "fixture-quota-block-a",
    "fixture-quota-block-b",
    "fixture-quota-race",
    "fixture-quota-preblock",
  ];
  const fixtureProjectList = fixtureQuotaProjects
    .map((projectId) => sqlLiteral(projectId))
    .join(", ");
  psql(`DELETE FROM quota_reservations WHERE project_id IN (${fixtureProjectList})`);
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM quota_reservations WHERE project_id IN (${fixtureProjectList})`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM quota_debits WHERE (provider = 'opencode-go' AND account IN ('quota-shared', 'quota-block'))
        OR (provider = 'quota-race-provider' AND account = 'quota-race')
        OR (provider = 'quota-preblock-provider' AND account = 'quota-preblock')`,
    ),
    "0",
  );
  // Clear the global quota fixtures so later pilots do not inherit exhausted
  // windows for the shared opencode-go models.
  psql(
    `DELETE FROM quotas WHERE provider IN ('opencode-go', 'quota-race-provider', 'quota-preblock-provider')`,
  );
}
