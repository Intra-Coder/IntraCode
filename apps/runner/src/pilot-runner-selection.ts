import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  claim,
  claimOffer,
  type ClaimOfferView,
  cli,
  client,
  confirmOffer,
  create,
  detail,
  ensureHealthyRunner,
  env,
  extraRunners,
  heartbeatSnapshot,
  models,
  pilotLockPort,
  psqlValue,
  reservations,
  type ReservationView,
  root,
  type RunDetail,
  type RunnerRow,
  runtimeIn,
  type RunView,
  setStatus,
  startWith,
  status,
  stopFixtureRunner,
  url,
  wait,
} from "./pilot-harness";
import type { StartupFacts } from "./pilot-startup";

async function verifyStaleEmergencyRecoveryFixes(): Promise<void> {
  // A stale Runner left in emergency is excluded from the global emergency
  // gate, so new Tasks proceed on healthy Runners, and the stale latch can be
  // reset explicitly without bypassing progress-era checks.
  await client.post("/api/runners", {
    id: "stale-emergency-runner",
    name: "Stale Emergency Runner",
    kind: "temporary",
    profile: "stale-emergency-profile",
    host: "pilot-host",
    workspaceRoot: "/tmp/controlled-stale-emergency-runner",
    capabilities: { tasks: ["explore"] },
    measurementLimits: [],
    margins: {},
  });
  const staleEmergencyHeartbeat = (
    overrides: Record<string, unknown> = {},
  ) => ({
    id: "stale-emergency-runner",
    name: "Stale Emergency Runner",
    kind: "temporary",
    host: "pilot-host",
    workspaceRoot: "/tmp/controlled-stale-emergency-runner",
    totalDiskMb: 200_000,
    freeDiskMb: 150_000,
    totalMemoryMb: 32_768,
    availableMemoryMb: 16_384,
    swapUsedMb: 0,
    cpuCount: 8,
    load1: 0,
    load5: 0,
    load15: 0,
    activeRuns: 0,
    measuredAt: new Date().toISOString(),
    ...overrides,
  });
  const staleEmergencyFirst = await client.post<{ stage?: string }>(
    "/api/runners/heartbeat",
    staleEmergencyHeartbeat({
      dependencies: [
        { name: "postgresql", status: "unavailable", detail: "in recovery" },
      ],
    }),
  );
  assert.equal(staleEmergencyFirst.stage, "emergency");
  const staleEmergencyVerify = await fetch(
    `${url}/api/runners/stale-emergency-runner/recovery/verify`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ verifiedBy: "pilot" }),
    },
  );
  assert.equal(staleEmergencyVerify.status, 409);
  await client.post("/api/projects", {
    id: "fixture-stale-emergency",
    name: "fixture-stale-emergency",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((x) => x + "#low"),
      allowedRunnerProfiles: ["stale-emergency-profile", "stale-gate-profile"],
      maxConcurrentRuns: 4,
    },
  });
  await ensureHealthyRunner("stale-gate-runner", {
    profile: "stale-gate-profile",
  });
  await wait(async () => {
    const current = await client.get<RunnerRow[]>("/api/runners");
    return (
      current.find((runner) => runner.id === "stale-emergency-runner")?.health
        ?.status === "stale"
    );
  });
  const staleGateRun = await create("stale-emergency-queue", "explore", 1, {
    projectId: "fixture-stale-emergency",
  });
  const staleGateOffer = await claimOffer("stale-gate-runner");
  assert.equal(staleGateOffer?.run.id, staleGateRun.id);
  assert.equal(staleGateOffer?.run.assignedRunner, "stale-gate-runner");
  assert.equal(
    staleGateOffer?.run.selection?.selectedRunnerId,
    "stale-gate-runner",
  );
  await setStatus(staleGateRun.id, "stale-gate-runner", "cancelled");
  await status(staleGateRun.id, "cancelled");
  const healthyReset = await fetch(
    `${url}/api/runners/stale-gate-runner/recovery/reset`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resetBy: "pilot" }),
    },
  );
  assert.equal(healthyReset.status, 409);
  const resetStaleCli = JSON.parse(
    execFileSync(
      process.execPath,
      [
        "apps/cli/src/index.ts",
        "runner",
        "reset-stage",
        "stale-emergency-runner",
        "--reset-by",
        "pilot",
        "--note",
        "stale emergency latch",
        "--json",
      ],
      { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    ),
  ) as RunnerRow;
  assert.equal(resetStaleCli.stage, "normal");
  assert.equal(typeof resetStaleCli.recoveryVerifiedAt, "string");
  const staleResetEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?type=capacity.stage-changed&runnerId=stale-emergency-runner");
  assert(
    staleResetEvents.some(
      (event) =>
        event.data.from === "emergency" &&
        event.data.to === "normal" &&
        event.data.reason === "stale runner reset" &&
        event.data.staleReset === true,
    ),
  );
}

/** A stale Runner receives nothing and keeps what it last reported. */
export async function verifyStaleRunnerExclusion() {
  await wait(async () => {
    const current = await client.get<RunnerRow[]>("/api/runners");
    return (
      current.find((runner) => runner.id === "external-1")?.health?.status ===
      "stale"
    );
  });
  const unclaimed = await create("stale-exclusion");
  assert.equal((await detail(unclaimed.id)).run.status, "queued");
  const staleClaim = await client.post<unknown>("/api/runs/claim", {
    runnerId: "external-1",
  });
  assert.equal(staleClaim, null);
  assert.equal((await detail(unclaimed.id)).run.status, "queued");
  const afterStale = await client.get<RunnerRow[]>("/api/runners");
  const preserved = afterStale.find((runner) => runner.id === "external-1");
  assert(preserved);
  assert.equal(preserved.profile, "external-ci");
  assert.deepEqual(preserved.measurementLimits, ["memory", "swap"]);
  assert.equal(preserved.metrics.activeProcesses, 88);
  assert.equal(typeof preserved.metrics.measuredAt, "string");
  assert.equal(preserved.health?.status, "stale");

  // Drain the stale-exclusion Run so later tests control the queue head.
  const drainedClaim = await claim("queue-drain-runner");
  assert.equal(drainedClaim?.id, unclaimed.id);
  await setStatus(unclaimed.id, "queue-drain-runner", "cancelled");
  await status(unclaimed.id, "cancelled");
}

export async function verifyRunnerSelection(
  input: Pick<StartupFacts, "opencodeLog">,
) {
  const { opencodeLog } = input;
  await stopFixtureRunner();
  // CLI lists reservations and creates Runs declaring shared resources.
  const cliHeldKey = "project:fixture/cli-held:1";
  const cliHeld = await create("cli-held", "explore", 1, {
    sharedResources: [cliHeldKey],
  });
  const cliHeldClaim = await claim("cli-runner");
  assert.equal(cliHeldClaim?.id, cliHeld.id);
  const cliUsage = cli("--help");
  assert(cliUsage.includes("--shared-resource"));
  const cliTtlProject = JSON.parse(
    cli(
      "project",
      "add",
      "--id",
      "cli-ttl",
      "--name",
      "cli-ttl",
      "--repo-path",
      join(root, "repo"),
      "--remote",
      "local",
      "--allowed-models",
      models.map((x) => x + "#low").join(","),
      "--autonomy",
      "0",
      "--resource-ttl-ms",
      "1500",
      "--host-resource-ttl-ms",
      "2500",
      "--capacity-reservation-ttl-ms",
      "1700",
    ),
  ) as { policy: Record<string, unknown> };
  assert.equal(cliTtlProject.policy.sharedResourceTtlMs, 1500);
  assert.equal(cliTtlProject.policy.capacityReservationTtlMs, 1700);
  assert.deepEqual(cliTtlProject.policy.sharedResourceTtlByScopeMs, {
    host: 2500,
  });
  const listedJson = JSON.parse(
    cli("reservations", "--json"),
  ) as ReservationView[];
  assert(
    listedJson.some(
      (reservation) =>
        reservation.runId === cliHeld.id &&
        reservation.resourceKey === cliHeldKey &&
        reservation.runnerId === "cli-runner" &&
        reservation.state === "active",
    ),
  );
  const listedHuman = cli("reservations");
  assert(listedHuman.includes(cliHeldKey));
  assert(listedHuman.includes(cliHeld.id));
  const createdOutput = cli(
    "run",
    "create",
    "--project",
    "fixture",
    "--task",
    "explore",
    "--ticket",
    "cli-created",
    "--prompt",
    "read",
    "--resources",
    "Project:Fixture/Cli:1, project:fixture/cli:1",
  );
  const createdId = createdOutput.match(/^run:\s+([0-9a-f-]+)/im)?.[1];
  assert(createdId);
  const cliCreated = await client.get<RunDetail>(`/api/runs/${createdId}`);
  assert.deepEqual(cliCreated.run.requirements.sharedResources, [
    "project:fixture/cli:1",
  ]);
  const cliClaim = await claim("cli-created-runner");
  assert.equal(cliClaim?.id, createdId);
  await setStatus(createdId, "cli-created-runner", "cancelled");
  await status(createdId, "cancelled");
  const aliasOutput = cli(
    "run",
    "create",
    "--project",
    "fixture",
    "--task",
    "explore",
    "--ticket",
    "cli-alias",
    "--prompt",
    "read",
    "--shared-resource",
    "Project:Fixture/Alias:1",
  );
  const aliasId = aliasOutput.match(/^run:\s+([0-9a-f-]+)/im)?.[1];
  assert(aliasId);
  const cliAlias = await client.get<RunDetail>(`/api/runs/${aliasId}`);
  assert.deepEqual(cliAlias.run.requirements.sharedResources, [
    "project:fixture/alias:1",
  ]);
  const aliasClaim = await claim("cli-alias-runner");
  assert.equal(aliasClaim?.id, aliasId);
  await setStatus(aliasId, "cli-alias-runner", "cancelled");
  await status(aliasId, "cancelled");
  await setStatus(cliHeld.id, "cli-runner", "cancelled");
  await status(cliHeld.id, "cancelled");
  const cliAll = JSON.parse(
    cli("reservations", "--state", "all", "--run", cliHeld.id, "--json"),
  ) as ReservationView[];
  assert.equal(cliAll.length, 1);
  assert.equal(cliAll[0]!.state, "released");

  // Invalid selection policy is rejected without storing the project.
  const invalidSelectionResponse = await fetch(`${url}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "invalid-selection",
      name: "invalid-selection",
      repoPath: join(root, "repo"),
      gitRemote: "local",
      policy: {
        autonomy: 0,
        allowedModels: models.map((x) => x + "#low"),
        maxConcurrentRuns: 0,
      },
    }),
  });
  assert.equal(invalidSelectionResponse.status, 400);
  assert((await invalidSelectionResponse.text()).includes("maxConcurrentRuns"));

  // A Runner returning after a stale heartbeat stays out of selection until
  // it reports local reconciliation, without losing its metrics or history.
  const absentProject = JSON.parse(
    cli(
      "project",
      "add",
      "--id",
      "fixture-absent",
      "--name",
      "fixture-absent",
      "--repo-path",
      join(root, "repo"),
      "--remote",
      "local",
      "--allowed-models",
      models.map((x) => x + "#low").join(","),
      "--autonomy",
      "0",
      "--allowed-runner-profiles",
      "absent-profile",
      "--max-concurrent-runs",
      "2",
    ),
  ) as { policy: Record<string, unknown> };
  assert.deepEqual(absentProject.policy.allowedRunnerProfiles, [
    "absent-profile",
  ]);
  assert.equal(absentProject.policy.maxConcurrentRuns, 2);
  await client.post("/api/runners", {
    id: "absent-runner",
    name: "Absent Runner",
    kind: "temporary",
    profile: "absent-profile",
    host: "pilot-host",
    workspaceRoot: "/tmp/absent-runner",
    capabilities: { tasks: ["explore"] },
    measurementLimits: [],
    margins: {},
  });
  const absentHeartbeat = {
    id: "absent-runner",
    name: "Absent Runner",
    kind: "temporary",
    host: "pilot-host",
    workspaceRoot: "/tmp/absent-runner",
    totalDiskMb: 200_000,
    freeDiskMb: 150_000,
    totalMemoryMb: 32_768,
    availableMemoryMb: 16_384,
    cpuCount: 8,
    load1: 0,
    load5: 0,
    load15: 0,
    activeRuns: 0,
  };
  await client.post("/api/runners/heartbeat", {
    ...absentHeartbeat,
    measuredAt: new Date().toISOString(),
  });
  await wait(async () => {
    const current = await client.get<RunnerRow[]>("/api/runners");
    return (
      current.find((runner) => runner.id === "absent-runner")?.health
        ?.status === "stale"
    );
  });
  const absenceRun = await create("absence-run", "explore", 1, {
    projectId: "fixture-absent",
  });
  const staleAbsentClaim = await client.post<RunView | null>(
    "/api/runs/claim",
    { runnerId: "absent-runner" },
  );
  assert.equal(staleAbsentClaim, null);
  assert.equal((await detail(absenceRun.id)).run.status, "queued");
  const returning = await client.post<{ reconciliationRequired?: boolean }>(
    "/api/runners/heartbeat",
    {
      ...absentHeartbeat,
      measuredAt: new Date().toISOString(),
    },
  );
  assert.equal(returning.reconciliationRequired, true);
  const unreconciled = (await client.get<RunnerRow[]>("/api/runners")).find(
    (runner) => runner.id === "absent-runner",
  );
  assert.equal(unreconciled?.reconciliationRequired, true);
  assert.equal(unreconciled?.health?.status, "healthy");
  const unreconciledClaim = await client.post<RunView | null>(
    "/api/runs/claim",
    { runnerId: "absent-runner" },
  );
  assert.equal(unreconciledClaim, null);
  assert.equal((await detail(absenceRun.id)).run.status, "queued");
  const cleared = await client.post<{ reconciliationRequired?: boolean }>(
    "/api/runners/heartbeat",
    {
      ...absentHeartbeat,
      measuredAt: new Date().toISOString(),
      reconciled: true,
    },
  );
  assert.equal(cleared.reconciliationRequired, false);
  const reconciledRunner = (await client.get<RunnerRow[]>("/api/runners")).find(
    (runner) => runner.id === "absent-runner",
  );
  assert.equal(reconciledRunner?.reconciliationRequired, false);
  assert.equal(reconciledRunner?.health?.status, "healthy");
  const absenceClaim = await claim("absent-runner");
  assert.equal(absenceClaim?.id, absenceRun.id);
  assert.equal(absenceClaim?.selection?.selectedRunnerId, "absent-runner");
  assert.equal(absenceClaim?.selection?.selectedProfile, "absent-profile");
  const absenceReservations = await client.get<
    Array<{ runnerId: string; state: string }>
  >(`/api/capacity-reservations?state=active&runId=${absenceRun.id}`);
  assert.equal(absenceReservations.length, 1);
  assert.equal(absenceReservations[0]?.runnerId, "absent-runner");
  const absenceCli = cli("run", "show", absenceRun.id);
  assert(absenceCli.includes("selection:"));
  assert(absenceCli.includes("absent-runner"));
  assert(absenceCli.includes("absent-profile"));
  await setStatus(absenceRun.id, "absent-runner", "cancelled");
  await status(absenceRun.id, "cancelled");
  const absenceReleased = await client.get<
    Array<{ state: string; releasedAt: string | null }>
  >(`/api/capacity-reservations?state=all&runId=${absenceRun.id}`);
  assert.equal(absenceReleased[0]?.state, "released");
  assert(absenceReleased[0]?.releasedAt);

  // Project concurrency and Task priority shape admission deterministically.
  const concurrencyProject = JSON.parse(
    cli(
      "project",
      "add",
      "--id",
      "fixture-concurrency",
      "--name",
      "fixture-concurrency",
      "--repo-path",
      join(root, "repo"),
      "--remote",
      "local",
      "--allowed-models",
      models.map((x) => x + "#low").join(","),
      "--autonomy",
      "0",
      "--allowed-runner-profiles",
      "concurrency-profile",
      "--max-concurrent-runs",
      "1",
    ),
  ) as { policy: Record<string, unknown> };
  assert.equal(concurrencyProject.policy.maxConcurrentRuns, 1);
  const priorityLow = await create("priority-low", "explore", 1, {
    projectId: "fixture-concurrency",
    priority: 10,
  });
  const priorityHigh = await create("priority-high", "explore", 1, {
    projectId: "fixture-concurrency",
    priority: 100,
  });
  await ensureHealthyRunner("concurrency-runner-a", {
    profile: "concurrency-profile",
  });
  const highClaim = await claim("concurrency-runner-a");
  assert.equal(highClaim?.id, priorityHigh.id);
  assert.equal(highClaim?.selection?.selectedRunnerId, "concurrency-runner-a");
  const highReservations = await client.get<
    Array<{ state: string; runnerId: string }>
  >(`/api/capacity-reservations?state=active&runId=${priorityHigh.id}`);
  assert.equal(highReservations.length, 1);
  assert.equal(highReservations[0]?.state, "active");
  await ensureHealthyRunner("concurrency-runner-b", {
    profile: "concurrency-profile",
  });
  const projectLimitedClaim = await client.post<RunView | null>(
    "/api/runs/claim",
    { runnerId: "concurrency-runner-b" },
  );
  assert.equal(projectLimitedClaim, null);
  assert.equal((await detail(priorityLow.id)).run.status, "queued");
  await setStatus(priorityHigh.id, "concurrency-runner-a", "cancelled");
  await status(priorityHigh.id, "cancelled");
  const releasedHigh = await client.get<Array<{ state: string }>>(
    `/api/capacity-reservations?state=all&runId=${priorityHigh.id}`,
  );
  assert.equal(releasedHigh[0]?.state, "released");
  await ensureHealthyRunner("concurrency-runner-b", {
    profile: "concurrency-profile",
  });
  const lowClaim = await claim("concurrency-runner-b");
  assert.equal(lowClaim?.id, priorityLow.id);
  assert.equal(lowClaim?.selection?.selectedRunnerId, "concurrency-runner-b");
  await setStatus(priorityLow.id, "concurrency-runner-b", "cancelled");
  await status(priorityLow.id, "cancelled");

  // Two real Runners with distinct identities, runtime roots and lock ports
  // share one Orchestrator/PostgreSQL and a local Git remote.
  await wait(async () => {
    const current = await client.get<RunnerRow[]>("/api/runners");
    return current.every((runner) => runner.health?.status === "stale");
  });
  const localRemote = join(root, "remote.git");
  execFileSync("git", ["clone", "-q", "--bare", ".", localRemote]);
  const multiRepo = join(root, "repo-multi");
  execFileSync("git", ["clone", "-q", localRemote, multiRepo]);
  execFileSync("git", [
    "-C",
    multiRepo,
    "update-ref",
    "refs/remotes/origin/dev",
    "HEAD",
  ]);
  await client.post("/api/projects", {
    id: "fixture-multi-b",
    name: "fixture-multi-b",
    repoPath: multiRepo,
    gitRemote: localRemote,
    policy: {
      autonomy: 0,
      allowedModels: [`${models[1]}#low`],
      preferredRunnerProfiles: ["multi-b-profile"],
      maxConcurrentRuns: 4,
    },
  });
  await client.post("/api/projects", {
    id: "fixture-multi-a",
    name: "fixture-multi-a",
    repoPath: multiRepo,
    gitRemote: localRemote,
    policy: {
      autonomy: 0,
      allowedModels: [`${models[1]}#low`],
      preferredRunnerProfiles: ["multi-a-profile"],
      maxConcurrentRuns: 4,
    },
  });
  await client.post("/api/projects", {
    id: "fixture-multi-hold",
    name: "fixture-multi-hold",
    repoPath: multiRepo,
    gitRemote: localRemote,
    policy: {
      autonomy: 0,
      allowedModels: [`${models[0]}#low`],
      preferredRunnerProfiles: ["multi-b-profile"],
      maxConcurrentRuns: 4,
    },
  });
  const multiA = startWith("runner", {
    FACTORY_RUNNER_ID: "multi-a",
    FACTORY_RUNNER_NAME: "Multi A",
    FACTORY_RUNNER_PROFILE: "multi-a-profile",
    FACTORY_RUNNER_HOST: "pilot-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_WORKSPACE_ROOT: join(root, "runtime-multi-a"),
    FACTORY_LOCK_PORT: String(pilotLockPort + 1),
    FACTORY_OPENCODE_TIMEOUT_MS: "10000",
  });
  const multiB = startWith("runner", {
    FACTORY_RUNNER_ID: "multi-b",
    FACTORY_RUNNER_NAME: "Multi B",
    FACTORY_RUNNER_PROFILE: "multi-b-profile",
    FACTORY_RUNNER_HOST: "pilot-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_WORKSPACE_ROOT: join(root, "runtime-multi-b"),
    FACTORY_LOCK_PORT: String(pilotLockPort + 2),
    FACTORY_OPENCODE_TIMEOUT_MS: "10000",
  });
  extraRunners.push(multiA, multiB);
  await wait(async () => {
    const current = await client.get<RunnerRow[]>("/api/runners");
    const a = current.find((runner) => runner.id === "multi-a");
    const b = current.find((runner) => runner.id === "multi-b");
    return (
      a?.health?.status === "healthy" &&
      b?.health?.status === "healthy" &&
      !a.reconciliationRequired &&
      !b.reconciliationRequired
    );
  });
  assert.equal(multiA.exitCode, null);
  assert.equal(multiB.exitCode, null);
  const multiRunnerRows = await client.get<RunnerRow[]>("/api/runners");
  const multiARow = multiRunnerRows.find((runner) => runner.id === "multi-a");
  const multiBRow = multiRunnerRows.find((runner) => runner.id === "multi-b");
  assert(multiARow && multiBRow);
  assert.notEqual(multiARow.workspaceRoot, multiBRow.workspaceRoot);
  assert.notEqual(multiARow.profile, multiBRow.profile);

  const multiSelected = await create("multi-select", "explore", 1, {
    projectId: "fixture-multi-b",
    prompt: "read",
  });
  await status(multiSelected.id, "succeeded");
  const multiSelectedDetail = await detail(multiSelected.id);
  assert.equal(multiSelectedDetail.run.assignedRunner, "multi-b");
  const multiSelection = multiSelectedDetail.run.selection;
  assert(multiSelection);
  assert.equal(multiSelection.selectedRunnerId, "multi-b");
  assert.equal(multiSelection.selectedProfile, "multi-b-profile");
  assert((multiSelection.evaluations?.length ?? 0) >= 2);
  const multiEvalA = multiSelection.evaluations?.find(
    (entry) => entry.runnerId === "multi-a",
  );
  const multiEvalB = multiSelection.evaluations?.find(
    (entry) => entry.runnerId === "multi-b",
  );
  assert.equal(multiEvalA?.eligible, true);
  assert.equal(multiEvalA?.selected, false);
  assert.equal(multiEvalB?.eligible, true);
  assert.equal(multiEvalB?.selected, true);
  assert.deepEqual(
    (multiSelection.evaluations ?? [])
      .filter((entry) => entry.eligible)
      .map((entry) => entry.runnerId)
      .sort(),
    ["multi-a", "multi-b"],
  );
  assert(
    multiSelectedDetail.events.some(
      (event) =>
        event.type === "runner.selected" && event.data.runnerId === "multi-b",
    ),
  );
  assert(
    multiSelectedDetail.events.some(
      (event) => event.type === "capacity.reserved",
    ),
  );
  assert(
    multiSelectedDetail.events.some(
      (event) => event.type === "capacity.released",
    ),
  );
  assert.equal(multiSelectedDetail.capacityReservations?.length, 1);
  assert.equal(
    multiSelectedDetail.capacityReservations?.[0]?.state,
    "released",
  );
  const multiSelectedCli = cli("run", "show", multiSelected.id);
  assert(multiSelectedCli.includes("selection:"));
  assert(multiSelectedCli.includes("multi-b"));
  assert(multiSelectedCli.includes("multi-b-profile"));
  const multiSelectedCliJson = JSON.parse(
    cli("run", "show", multiSelected.id, "--json"),
  ) as { run: RunView };
  assert.equal(multiSelectedCliJson.run.selection?.selectedRunnerId, "multi-b");

  const multiRefused = await create("multi-capacity", "explore", 1e12, {
    projectId: "fixture-multi-b",
    prompt: "read",
  });
  await status(multiRefused.id, "blocked");
  const multiRefusedDetail = await detail(multiRefused.id);
  assert.equal(multiRefusedDetail.run.result?.reason, "capacity");
  assert.equal(multiRefusedDetail.run.assignedRunner, null);
  assert(multiRefusedDetail.run.error?.includes("insufficient disk"));
  const refusedSelection = multiRefusedDetail.run.selection;
  assert(refusedSelection);
  assert.equal(refusedSelection.selectedRunnerId, null);
  assert.equal(refusedSelection.capacityRejected, true);
  assert((refusedSelection.evaluations?.length ?? 0) >= 2);
  const refusedEvaluations = refusedSelection.evaluations ?? [];
  for (const runnerId of ["multi-a", "multi-b"]) {
    const matched = refusedEvaluations.find(
      (candidate) => candidate.runnerId === runnerId,
    );
    assert(matched);
    assert.equal(matched.eligible, false);
    assert(matched.reasons.join(" ").includes("insufficient disk"));
  }
  assert(refusedSelection.reasons?.join(" ").includes("insufficient disk"));
  assert(
    !existsSync(runtimeIn(join(root, "runtime-multi-a"), multiRefused.id)),
  );
  assert(
    !existsSync(runtimeIn(join(root, "runtime-multi-b"), multiRefused.id)),
  );
  assert(!readFileSync(opencodeLog, "utf8").includes("multi-capacity"));
  const multiRefusedCli = cli("run", "show", multiRefused.id);
  assert(multiRefusedCli.includes("selection:"));
  assert(multiRefusedCli.includes("insufficient disk"));

  const multiHostKey = "host:pilot-host/port:5432";
  const portHolder = await create("multi-port-holder", "explore", 1, {
    projectId: "fixture-multi-hold",
    sharedResources: [multiHostKey],
    prompt: "HOLD-PORT read",
  });
  await status(portHolder.id, "running");
  const holderDetail = await detail(portHolder.id);
  assert.equal(holderDetail.run.assignedRunner, "multi-b");
  assert.equal(holderDetail.run.selection?.selectedRunnerId, "multi-b");
  await wait(async () =>
    existsSync(runtimeIn(join(root, "runtime-multi-b"), portHolder.id)),
  );
  assert(!existsSync(runtimeIn(join(root, "runtime-multi-a"), portHolder.id)));
  const activePortReservation = (await reservations("state=active")).find(
    (reservation) => reservation.runId === portHolder.id,
  );
  assert.equal(activePortReservation?.resourceKey, multiHostKey);
  assert.equal(activePortReservation?.runnerId, "multi-b");
  const portContender = await create("multi-port-contender", "explore", 1, {
    projectId: "fixture-multi-a",
    sharedResources: [multiHostKey],
    prompt: "read",
  });
  await status(portContender.id, "blocked");
  const contenderDetail = await detail(portContender.id);
  assert.equal(contenderDetail.run.assignedRunner, "multi-a");
  assert.equal(contenderDetail.run.selection?.selectedRunnerId, "multi-a");
  assert(contenderDetail.run.error?.includes(multiHostKey));
  assert(contenderDetail.run.error?.includes(portHolder.id));
  assert(
    !existsSync(runtimeIn(join(root, "runtime-multi-a"), portContender.id)),
  );
  assert(
    !existsSync(runtimeIn(join(root, "runtime-multi-b"), portContender.id)),
  );
  const multiConflictEvents = contenderDetail.events.filter(
    (event) => event.type === "resource.conflict",
  );
  assert.equal(multiConflictEvents.length, 1);
  assert.equal(multiConflictEvents[0]?.data.key, multiHostKey);
  assert.equal(multiConflictEvents[0]?.data.conflictingRunId, portHolder.id);
  assert(
    (contenderDetail.capacityReservations ?? []).every(
      (reservation) => reservation.state === "released",
    ),
  );
  await status(portHolder.id, "succeeded");
  const holderAfter = await detail(portHolder.id);
  assert(
    holderAfter.capacityReservations?.some(
      (reservation) => reservation.state === "released",
    ),
  );

  // Capacity stages: pressure reduces effective concurrency and records the transition.
  await client.post("/api/runners", {
    id: "pressure-runner",
    name: "Pressure Runner",
    kind: "temporary",
    profile: "pressure-profile",
    host: "pilot-host",
    workspaceRoot: "/tmp/controlled-pressure-runner",
    capabilities: { tasks: ["explore"] },
    measurementLimits: [],
    margins: {},
  });
  const pressureHeartbeat = (overrides: Record<string, unknown> = {}) => ({
    id: "pressure-runner",
    name: "Pressure Runner",
    kind: "temporary",
    host: "pilot-host",
    workspaceRoot: "/tmp/controlled-pressure-runner",
    totalDiskMb: 200_000,
    freeDiskMb: 150_000,
    totalMemoryMb: 32_768,
    availableMemoryMb: 16_384,
    swapUsedMb: 0,
    cpuCount: 8,
    load1: 0,
    load5: 0,
    load15: 0,
    activeRuns: 0,
    measuredAt: new Date().toISOString(),
    ...overrides,
  });
  const pressureFirst = await client.post<{
    stage?: string;
    effectiveMaxConcurrentRuns?: number;
  }>("/api/runners/heartbeat", pressureHeartbeat({ cpuUsagePercent: 90 }));
  assert.equal(pressureFirst.stage, "pressure");
  assert.equal(pressureFirst.effectiveMaxConcurrentRuns, 2);
  const pressureRunner = (await client.get<RunnerRow[]>("/api/runners")).find(
    (runner) => runner.id === "pressure-runner",
  );
  assert(pressureRunner);
  assert.equal(pressureRunner.stage, "pressure");
  assert.equal(pressureRunner.metrics.stage, "pressure");
  assert.equal(pressureRunner.effectiveMaxConcurrentRuns, 2);
  assert.equal(pressureRunner.pendingCapacityReservations, 0);
  const pressureEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?type=capacity.stage-changed&runnerId=pressure-runner");
  const pressureTransition = pressureEvents.find(
    (event) => event.data.to === "pressure",
  );
  assert(pressureTransition);
  assert.equal(pressureTransition.data.from, "normal");
  assert(
    (pressureTransition.data.reason as string).includes(
      "cpu usage pressure: 90%",
    ),
  );
  assert.equal(
    (pressureTransition.data.values as Record<string, unknown>).cpuUsagePercent,
    90,
  );
  assert.equal(pressureTransition.data.effectiveMaxConcurrentRuns, 2);

  await client.post("/api/projects", {
    id: "fixture-pressure",
    name: "fixture-pressure",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((x) => x + "#low"),
      allowedRunnerProfiles: ["pressure-profile"],
      maxConcurrentRuns: 4,
    },
  });
  const pressureReservationRun = await create(
    "pressure-reserved",
    "explore",
    1,
    {
      projectId: "fixture-pressure",
    },
  );
  await client.post(
    "/api/runners/heartbeat",
    pressureHeartbeat({ cpuUsagePercent: 90 }),
  );
  const pressureClaim = await client.post<ClaimOfferView | null>(
    "/api/runs/claim",
    { runnerId: "pressure-runner" },
  );
  assert.equal(pressureClaim?.run.id, pressureReservationRun.id);
  assert.equal(pressureClaim?.offer.state, "offered");
  const pressureConfirmed = await confirmOffer(
    "pressure-runner",
    pressureClaim!.offer.id,
  );
  assert.equal(pressureConfirmed.run.id, pressureReservationRun.id);
  assert.equal(pressureConfirmed.capacityReservation?.state, "active");
  const pressureActiveRunner = (
    await client.get<RunnerRow[]>("/api/runners")
  ).find((runner) => runner.id === "pressure-runner");
  assert(pressureActiveRunner);
  assert.equal(pressureActiveRunner.effectiveMaxConcurrentRuns, 2);
  assert.equal(pressureActiveRunner.capacityReservations?.length, 1);
  assert.equal(pressureActiveRunner.pendingCapacityReservations, 1);
  const statusWithPressure = await client.get<{ runners: RunnerRow[] }>(
    "/api/status",
  );
  const statusPressureRunner = statusWithPressure.runners.find(
    (runner) => runner.id === "pressure-runner",
  );
  assert(statusPressureRunner);
  assert.equal(statusPressureRunner.stage, "pressure");
  assert.equal(statusPressureRunner.effectiveMaxConcurrentRuns, 2);
  assert.equal(statusPressureRunner.capacityReservations?.length, 1);
  const cliPressure = execFileSync(
    process.execPath,
    ["apps/cli/src/index.ts", "runners"],
    { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  assert(cliPressure.includes("estágio pressure"));
  assert(cliPressure.includes("concorrência efetiva 2"));
  assert(cliPressure.includes("Reservas de capacidade: 1"));
  assert(cliPressure.includes(pressureReservationRun.id));
  const cliCapacityReservations = JSON.parse(
    execFileSync(
      process.execPath,
      [
        "apps/cli/src/index.ts",
        "capacity-reservations",
        "--state",
        "active",
        "--runner",
        "pressure-runner",
        "--json",
      ],
      { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    ),
  ) as Array<{ runId: string; state: string }>;
  assert.equal(cliCapacityReservations.length, 1);
  assert.equal(cliCapacityReservations[0]?.state, "active");
  await setStatus(pressureReservationRun.id, "pressure-runner", "cancelled");
  await status(pressureReservationRun.id, "cancelled");

  // With pressure active, the same two active Runs now exceed effective
  // concurrency (2/2), while normal stage still admits them (2/4).
  const pressureBlockedRun = await create("pressure-c", "explore", 1, {
    projectId: "fixture-pressure",
  });
  await client.post(
    "/api/runners/heartbeat",
    pressureHeartbeat({ cpuUsagePercent: 90, activeRuns: 2 }),
  );
  const pressureBlockedClaim = await client.post<RunView | null>(
    "/api/runs/claim",
    { runnerId: "pressure-runner" },
  );
  assert.equal(pressureBlockedClaim, null);
  await status(pressureBlockedRun.id, "blocked");
  const pressureBlockedDetail = await detail(pressureBlockedRun.id);
  assert.equal(pressureBlockedDetail.run.result?.reason, "capacity");
  assert(pressureBlockedDetail.run.error?.includes("max concurrency (2/2)"));
  assert.equal(pressureBlockedDetail.run.assignedRunner, null);
  assert(!existsSync(join(root, "runtime", "runs", pressureBlockedRun.id)));
  assert(
    !existsSync(
      runtimeIn(join(root, "runtime-multi-a"), pressureBlockedRun.id),
    ),
  );
  assert(
    !existsSync(
      runtimeIn(join(root, "runtime-multi-b"), pressureBlockedRun.id),
    ),
  );
  assert((pressureBlockedDetail.capacityReservations ?? []).length === 0);
  const pressureNormal = await client.post<{
    stage?: string;
    effectiveMaxConcurrentRuns?: number;
  }>(
    "/api/runners/heartbeat",
    pressureHeartbeat({ cpuUsagePercent: 10, activeRuns: 2 }),
  );
  assert.equal(pressureNormal.stage, "normal");
  assert.equal(pressureNormal.effectiveMaxConcurrentRuns, 4);
  const normalAllowedRun = await create(
    "pressure-normal-allowed",
    "explore",
    1,
    {
      projectId: "fixture-pressure",
    },
  );
  const normalAllowedClaim = await client.post<ClaimOfferView | null>(
    "/api/runs/claim",
    { runnerId: "pressure-runner" },
  );
  assert.equal(normalAllowedClaim?.run.id, normalAllowedRun.id);
  assert.equal(normalAllowedClaim?.offer.state, "offered");
  const normalAllowedConfirmed = await confirmOffer(
    "pressure-runner",
    normalAllowedClaim!.offer.id,
  );
  assert.equal(normalAllowedConfirmed.run.id, normalAllowedRun.id);
  await setStatus(normalAllowedRun.id, "pressure-runner", "cancelled");
  await status(normalAllowedRun.id, "cancelled");
  await client.post(
    "/api/runners/heartbeat",
    pressureHeartbeat({ cpuUsagePercent: 10, activeRuns: 0 }),
  );

  // Emergency blocks new Runs with the dependency reason; recovery requires
  // explicit verification before returning to normal and resuming work.
  await client.post("/api/runners", {
    id: "emergency-runner",
    name: "Emergency Runner",
    kind: "temporary",
    profile: "emergency-profile",
    host: "pilot-host",
    workspaceRoot: "/tmp/controlled-emergency-runner",
    capabilities: { tasks: ["explore"] },
    measurementLimits: [],
    margins: {},
  });
  const emergencyHeartbeat = (overrides: Record<string, unknown> = {}) => ({
    id: "emergency-runner",
    name: "Emergency Runner",
    kind: "temporary",
    host: "pilot-host",
    workspaceRoot: "/tmp/controlled-emergency-runner",
    totalDiskMb: 200_000,
    freeDiskMb: 150_000,
    totalMemoryMb: 32_768,
    availableMemoryMb: 16_384,
    swapUsedMb: 0,
    cpuCount: 8,
    load1: 0,
    load5: 0,
    load15: 0,
    activeRuns: 0,
    measuredAt: new Date().toISOString(),
    ...overrides,
  });
  await client.post("/api/projects", {
    id: "fixture-emergency",
    name: "fixture-emergency",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((x) => x + "#low"),
      allowedRunnerProfiles: ["emergency-profile"],
      maxConcurrentRuns: 4,
    },
  });
  const emergencyBeat = await client.post<{
    stage?: string;
    effectiveMaxConcurrentRuns?: number;
  }>(
    "/api/runners/heartbeat",
    emergencyHeartbeat({
      dependencies: [
        { name: "postgresql", status: "unavailable", detail: "in recovery" },
      ],
    }),
  );
  assert.equal(emergencyBeat.stage, "emergency");
  assert.equal(emergencyBeat.effectiveMaxConcurrentRuns, 0);
  const emergencyRunnerRow = (
    await client.get<RunnerRow[]>("/api/runners")
  ).find((runner) => runner.id === "emergency-runner");
  assert(emergencyRunnerRow);
  assert.equal(emergencyRunnerRow.stage, "emergency");
  assert.equal(emergencyRunnerRow.effectiveMaxConcurrentRuns, 0);
  const emergencyEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?type=capacity.stage-changed&runnerId=emergency-runner");
  const emergencyTransition = emergencyEvents.find(
    (event) => event.data.to === "emergency",
  );
  assert(emergencyTransition);
  assert.equal(emergencyTransition.data.from, "normal");
  assert(
    (emergencyTransition.data.reason as string).includes(
      "dependency unavailable: postgresql",
    ),
  );
  assert((emergencyTransition.data.reason as string).includes("in recovery"));
  assert.deepEqual(
    (
      emergencyTransition.data.values as {
        dependencies?: Array<Record<string, unknown>>;
      }
    ).dependencies,
    [{ name: "postgresql", status: "unavailable", detail: "in recovery" }],
  );
  assert.equal(emergencyTransition.data.effectiveMaxConcurrentRuns, 0);
  const prematureVerify = await fetch(
    `${url}/api/runners/emergency-runner/recovery/verify`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    },
  );
  assert.equal(prematureVerify.status, 409);

  const emergencyBlockedRun = await create("emergency-blocked", "explore", 1, {
    projectId: "fixture-emergency",
  });
  await status(emergencyBlockedRun.id, "blocked");
  const emergencyBlockedDetail = await detail(emergencyBlockedRun.id);
  assert.equal(emergencyBlockedDetail.run.result?.reason, "emergency");
  assert.equal(emergencyBlockedDetail.run.assignedRunner, null);
  assert(emergencyBlockedDetail.run.error?.includes("postgresql"));
  assert(emergencyBlockedDetail.run.error?.includes("in recovery"));
  assert(
    emergencyBlockedDetail.events.some(
      (event) =>
        event.type === "capacity.denied" &&
        event.data.reason === "emergency" &&
        (event.data.reasons as string[]).join(" ").includes("postgresql"),
    ),
  );
  assert(
    emergencyBlockedDetail.events.some((event) => event.type === "run.blocked"),
  );
  assert((emergencyBlockedDetail.capacityReservations ?? []).length === 0);
  assert(!existsSync(join(root, "runtime", "runs", emergencyBlockedRun.id)));
  assert(
    !existsSync(
      runtimeIn(join(root, "runtime-multi-a"), emergencyBlockedRun.id),
    ),
  );
  assert(
    !existsSync(
      runtimeIn(join(root, "runtime-multi-b"), emergencyBlockedRun.id),
    ),
  );
  assert(!readFileSync(opencodeLog, "utf8").includes("emergency-blocked"));

  const recoveryBeat = await client.post<{
    stage?: string;
    effectiveMaxConcurrentRuns?: number;
  }>(
    "/api/runners/heartbeat",
    emergencyHeartbeat({
      dependencies: [{ name: "postgresql", status: "ok" }],
    }),
  );
  assert.equal(recoveryBeat.stage, "recovery");
  assert.equal(recoveryBeat.effectiveMaxConcurrentRuns, 1);
  const recoveryRunnerRow = (
    await client.get<RunnerRow[]>("/api/runners")
  ).find((runner) => runner.id === "emergency-runner");
  assert(recoveryRunnerRow);
  assert.equal(recoveryRunnerRow.stage, "recovery");
  assert.equal(recoveryRunnerRow.effectiveMaxConcurrentRuns, 1);
  const recoveryEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?type=capacity.stage-changed&runnerId=emergency-runner");
  assert(
    recoveryEvents.some(
      (event) =>
        event.data.from === "emergency" &&
        event.data.to === "recovery" &&
        (event.data.reason as string).includes(
          "recovery requires verification",
        ),
    ),
  );
  const stillRecovery = await client.post<{ stage?: string }>(
    "/api/runners/heartbeat",
    emergencyHeartbeat({
      dependencies: [{ name: "postgresql", status: "ok" }],
    }),
  );
  assert.equal(stillRecovery.stage, "recovery");
  const verifiedCli = JSON.parse(
    execFileSync(
      process.execPath,
      [
        "apps/cli/src/index.ts",
        "runner",
        "verify-recovery",
        "emergency-runner",
        "--verified-by",
        "pilot",
        "--note",
        "dependencies recovered",
        "--json",
      ],
      { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    ),
  ) as RunnerRow;
  assert.equal(verifiedCli.stage, "normal");
  assert.equal(verifiedCli.effectiveMaxConcurrentRuns, 4);
  assert.equal(typeof verifiedCli.recoveryVerifiedAt, "string");
  const verifiedRunner = (await client.get<RunnerRow[]>("/api/runners")).find(
    (runner) => runner.id === "emergency-runner",
  );
  assert(verifiedRunner);
  assert.equal(verifiedRunner.stage, "normal");
  assert.equal(verifiedRunner.effectiveMaxConcurrentRuns, 4);
  const verifiedEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?type=capacity.stage-changed&runnerId=emergency-runner");
  assert(
    verifiedEvents.some(
      (event) =>
        event.data.from === "recovery" &&
        event.data.to === "normal" &&
        event.data.reason === "recovery verified" &&
        event.data.verified === true,
    ),
  );
  const resumedRun = await create("emergency-resumed", "explore", 1, {
    projectId: "fixture-emergency",
  });
  await client.post(
    "/api/runners/heartbeat",
    emergencyHeartbeat({
      dependencies: [{ name: "postgresql", status: "ok" }],
    }),
  );
  const resumedClaim = await client.post<ClaimOfferView | null>(
    "/api/runs/claim",
    { runnerId: "emergency-runner" },
  );
  assert.equal(resumedClaim?.run.id, resumedRun.id);
  assert.equal(resumedClaim?.run.assignedRunner, "emergency-runner");
  assert.equal(
    resumedClaim?.run.selection?.selectedRunnerId,
    "emergency-runner",
  );
  assert.equal(resumedClaim?.offer.state, "offered");
  const resumedConfirmed = await confirmOffer(
    "emergency-runner",
    resumedClaim!.offer.id,
  );
  assert.equal(resumedConfirmed.run.id, resumedRun.id);
  await setStatus(resumedRun.id, "emergency-runner", "cancelled");
  await status(resumedRun.id, "cancelled");
  // Heartbeat keeps the last recovery verification metadata in stage_details.
  assert.equal(
    psqlValue(
      `SELECT stage_details->'verification'->>'verifiedBy' FROM runners WHERE id = 'emergency-runner'`,
    ),
    "pilot",
  );
  assert.equal(
    psqlValue(
      `SELECT stage_details->'verification'->>'note' FROM runners WHERE id = 'emergency-runner'`,
    ),
    "dependencies recovered",
  );

  await verifyStaleEmergencyRecoveryFixes();

  // Real observed consumption from a finished Run recalibrates admission for
  // the same project and Task, exposing the estimate and its history.
  await client.post("/api/projects", {
    id: "fixture-recalibration",
    name: "fixture-recalibration",
    repoPath: multiRepo,
    gitRemote: localRemote,
    policy: {
      autonomy: 0,
      allowedModels: [`${models[1]}#low`],
      allowedRunnerProfiles: ["multi-a-profile"],
      maxConcurrentRuns: 4,
    },
  });
  const recalHistory = await create("recal-history", "explore", 1, {
    projectId: "fixture-recalibration",
    prompt: "RECALIBRATE",
  });
  await status(recalHistory.id, "succeeded");
  const recalHistoryDetail = await detail(recalHistory.id);
  assert.equal(recalHistoryDetail.run.assignedRunner, "multi-a");
  assert.equal(recalHistoryDetail.run.selection?.estimate?.source, "request");
  const observed = recalHistoryDetail.consumption;
  assert(observed);
  assert.equal(observed.runnerId, "multi-a");
  assert(observed.diskMb > 32);
  assert(observed.memoryMb > 1);
  assert(observed.cpuCores > 0);
  assert(Number.isFinite(Date.parse(observed.measuredAt ?? "")));
  assert(
    recalHistoryDetail.events.some(
      (event) => event.type === "capacity.observed",
    ),
  );
  const invalidConsumptionResponse = await fetch(
    `${url}/api/runs/${recalHistory.id}/status`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId: "multi-a",
        fencingToken: recalHistoryDetail.run.fencingToken,
        status: "cancelled",
        consumption: { diskMb: -1, memoryMb: 1, cpuCores: 1 },
      }),
    },
  );
  assert.equal(invalidConsumptionResponse.status, 400);

  // Switch the project to a tight Runner whose policy margins leave 32 MiB
  // usable: the 1 MiB request fit before history, the ~65 MiB calibrated
  // estimate does not.
  await client.post("/api/projects", {
    id: "fixture-recalibration",
    name: "fixture-recalibration",
    repoPath: multiRepo,
    gitRemote: localRemote,
    policy: {
      autonomy: 0,
      allowedModels: [`${models[1]}#low`],
      allowedRunnerProfiles: ["recal-profile"],
      maxConcurrentRuns: 4,
    },
  });
  const recalHeartbeat = async () =>
    client.post("/api/runners/heartbeat", {
      ...heartbeatSnapshot("recal-runner", "recal-host"),
      freeDiskMb: 7168 + 32,
      availableMemoryMb: 16_384,
      cpuCount: 8,
      measuredAt: new Date().toISOString(),
    });
  await client.post("/api/runners", {
    id: "recal-runner",
    name: "Recalibration Runner",
    kind: "temporary",
    profile: "recal-profile",
    host: "recal-host",
    workspaceRoot: "/tmp/recal-runner",
    capabilities: { tasks: ["explore", "decompose"] },
    measurementLimits: [],
    margins: {},
  });
  await recalHeartbeat();
  const recalBlocked = await create("recal-blocked", "explore", 1, {
    projectId: "fixture-recalibration",
    prompt: "read",
  });
  const recalBlockedClaim = await client.post<RunView | null>(
    "/api/runs/claim",
    { runnerId: "recal-runner" },
  );
  assert.equal(recalBlockedClaim, null);
  await status(recalBlocked.id, "blocked");
  const recalBlockedDetail = await detail(recalBlocked.id);
  assert.equal(recalBlockedDetail.run.result?.reason, "capacity");
  assert.equal(recalBlockedDetail.run.assignedRunner, null);
  assert(recalBlockedDetail.run.error?.includes("insufficient disk"));
  const recalSelection = recalBlockedDetail.run.selection;
  assert(recalSelection);
  assert.equal(recalSelection.estimate?.source, "history");
  assert.equal(recalSelection.estimate?.sampleCount, 1);
  assert.deepEqual(
    recalSelection.estimate?.history.map((entry) => entry.runId),
    [recalHistory.id],
  );
  assert((recalSelection.estimate?.estimated.diskMb ?? 0) > 32);
  assert((recalSelection.estimate?.estimated.memoryMb ?? 0) > 1);
  assert(
    recalSelection.estimate?.history[0]?.observed.diskMb === observed.diskMb,
  );
  assert.equal(recalSelection.capacityRejected, true);
  assert(
    recalBlockedDetail.events.some(
      (event) =>
        event.type === "capacity.denied" &&
        (event.data as { estimate?: { source?: string } }).estimate?.source ===
          "history",
    ),
  );
  const recalBlockedCli = cli("run", "show", recalBlocked.id);
  assert(recalBlockedCli.includes("estimate:"));
  assert(recalBlockedCli.includes(recalHistory.id));
  assert(recalBlockedCli.includes("insufficient disk"));
  const recalBlockedCliJson = JSON.parse(
    cli("run", "show", recalBlocked.id, "--json"),
  ) as { run: RunView };
  assert.equal(recalBlockedCliJson.run.selection?.estimate?.source, "history");
  assert(!readFileSync(opencodeLog, "utf8").includes("recal-blocked"));

  // History is scoped to the project and Task: another Task keeps the declared
  // request and is admitted by the same tight Runner.
  await recalHeartbeat();
  const recalOtherTask = await create("recal-other-task", "decompose", 1, {
    projectId: "fixture-recalibration",
    prompt: "read",
  });
  const recalOtherClaimResult = await client.post<ClaimOfferView | null>(
    "/api/runs/claim",
    { runnerId: "recal-runner" },
  );
  assert(recalOtherClaimResult);
  assert.equal(recalOtherClaimResult.offer.state, "offered");
  const recalOtherClaim = recalOtherClaimResult.run;
  assert.equal(recalOtherClaim.id, recalOtherTask.id);
  assert.equal(recalOtherClaim.selection?.estimate?.source, "request");
  assert.deepEqual(recalOtherClaim.selection?.estimate?.estimated, {
    diskMb: 1,
    memoryMb: 1,
    cpuCores: 0.1,
  });
  await setStatus(recalOtherTask.id, "recal-runner", "cancelled");
  await status(recalOtherTask.id, "cancelled");
}
