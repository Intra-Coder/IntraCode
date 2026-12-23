import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  formatCacheBudgetLine,
  formatKindSummaryLine,
  formatPendingCounts,
} from "@software-factory/core";
import { scanInventory } from "./inventory";
import {
  client,
  create,
  databaseAdapter,
  databaseExists,
  detail,
  env,
  legacyDb,
  registerRunner,
  reservations,
  root,
  runnerHost,
  type RunnerRow,
  runtime,
  type RunView,
  status,
  unknownContent,
  unknownDir,
  unknownMarker,
  url,
  wait,
} from "./pilot-harness";
import type { OwnedResourcesFacts } from "./pilot-owned-resources";
import type { RunSuccessFacts } from "./pilot-run-success";
import type { StartupFacts } from "./pilot-startup";

export async function verifySharedResources(
  input: Pick<StartupFacts, "opencodeLog"> &
    Pick<RunSuccessFacts, "serviceRun"> &
    Pick<OwnedResourcesFacts, "ownedDbRunName" | "blockedDbRunName">,
) {
  const { opencodeLog, serviceRun, ownedDbRunName, blockedDbRunName } = input;
  // Capacity and policy-blocked Runs create no runtime, worktree, or process.
  const opencodeCalls = existsSync(opencodeLog)
    ? readFileSync(opencodeLog, "utf8")
    : "";
  assert(!opencodeCalls.includes("capacity"));
  assert(!opencodeCalls.includes("policy"));
  await wait(async () => {
    const runners = await client.get<RunnerRow[]>("/api/runners");
    const fixture = runners.find((runner) => runner.id === "fixture");
    const pendingSummary = fixture?.metrics?.pendingResources;
    return (
      typeof fixture?.metrics?.stage === "string" &&
      (pendingSummary?.unknownCount ?? 0) >= 2 &&
      (pendingSummary?.byKind.find((kind) => kind.kind === "local-service")
        ?.ownedCount ?? 0) >= 1 &&
      (pendingSummary?.byKind.find((kind) => kind.kind === "worktree")
        ?.ownedCount ?? 0) >= 1
    );
  });
  const runners = await client.get<RunnerRow[]>("/api/runners");
  const fixture = runners.find((runner) => runner.id === "fixture");
  assert(fixture);
  assert.equal(fixture.profile, "pilot-local");
  assert(fixture.capabilities.tasks.includes("explore"));
  assert(Number.isFinite(fixture.margins.maxConcurrentRuns));
  assert(fixture.health);
  assert.equal(fixture.health.status, "healthy");
  assert(Number.isFinite(fixture.health.ageMs));
  assert.equal(typeof fixture.metrics.measuredAt, "string");
  assert(!Number.isNaN(Date.parse(fixture.metrics.measuredAt ?? "")));
  assert.equal(fixture.metrics.activeRuns, 0);
  assert.equal(typeof fixture.metrics.activeProcesses, "number");
  assert(Array.isArray(fixture.metrics.unmeasuredSignals));
  assert(!fixture.metrics.unmeasuredSignals?.includes("disk"));
  assert(Array.isArray(fixture.metrics.dependencies));
  assert.deepEqual(
    fixture.metrics.dependencies.find((dep) => dep.name === "postgresql"),
    { name: "postgresql", status: "ok" },
  );
  const stage = fixture.metrics.stage;
  assert.equal(typeof stage, "string");
  const pending = fixture.metrics.pendingResources;
  assert(pending);
  assert(pending.unknownCount >= 2);
  const tempKind = pending.byKind.find((kind) => kind.kind === "temp-dir");
  assert(tempKind);
  assert(tempKind.count >= 1);
  assert(tempKind.unknownCount >= 1);
  assert.equal(typeof tempKind.approximateBytes, "number");
  assert.equal(typeof tempKind.oldestAgeSeconds, "number");
  const databaseKind = pending.byKind.find((kind) => kind.kind === "database");
  assert(databaseKind);
  assert(databaseKind.unknownCount >= 1);
  assert.equal(typeof databaseKind.approximateBytes, "number");
  assert(pending.cacheBudget);
  assert.equal(pending.cacheBudget.overBudget, false);
  const serviceKind = pending.byKind.find(
    (kind) => kind.kind === "local-service",
  );
  assert(serviceKind);
  assert(serviceKind.ownedCount >= 1);
  assert(
    pending.byKind.find((kind) => kind.kind === "worktree")?.ownedCount ??
      0 >= 1,
  );
  assert.equal(
    pending.totalCount,
    pending.byKind.reduce((total, kind) => total + kind.count, 0),
  );
  assert.equal(
    pending.approximateBytes,
    pending.byKind.reduce((total, kind) => total + kind.approximateBytes, 0),
  );

  const statusSummary = await client.get<{ runners: RunnerRow[] }>(
    "/api/status",
  );
  const statusFixture = statusSummary.runners.find(
    (runner) => runner.id === "fixture",
  );
  assert(statusFixture);
  assert.equal(statusFixture.metrics.stage, stage);
  assert.deepEqual(
    statusFixture.metrics.pendingResources?.byKind,
    pending.byKind,
  );

  const cliStatusText = execFileSync(
    process.execPath,
    ["apps/cli/src/index.ts", "status"],
    { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  assert(cliStatusText.includes(`estágio ${stage}`));
  assert(cliStatusText.includes(`Pendências: ${formatPendingCounts(pending)}`));
  for (const kind of pending.byKind) {
    assert(cliStatusText.includes(formatKindSummaryLine(kind)));
  }
  assert(cliStatusText.includes(formatCacheBudgetLine(pending.cacheBudget)));
  assert(cliStatusText.includes("desconhecidos"));
  assert(cliStatusText.includes("próprios"));
  assert(cliStatusText.includes("temp-dir:"));
  const statusJson = JSON.parse(
    execFileSync(
      process.execPath,
      ["apps/cli/src/index.ts", "status", "--json"],
      { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    ),
  );
  assert(
    statusJson.runners.some(
      (runner: RunnerRow) =>
        runner.id === "fixture" &&
        (runner.metrics.pendingResources?.unknownCount ?? 0) >= 2 &&
        (runner.metrics.pendingResources?.byKind.find(
          (kind) => kind.kind === "database",
        )?.unknownCount ?? 0) >= 1,
    ),
  );

  // Runner registration via CLI, declared limitations and expanded heartbeat.
  const registerCli = execFileSync(
    process.execPath,
    [
      "apps/cli/src/index.ts",
      "runner",
      "register",
      "--id",
      "external-1",
      "--name",
      "External Runner",
      "--kind",
      "temporary",
      "--profile",
      "external-ci",
      "--host",
      "remote-host",
      "--workspace-root",
      "/srv/sf-runtime",
      "--tasks",
      "explore,decompose",
      "--unmeasured",
      "memory,swap",
      "--max-concurrent-runs",
      "2",
      "--min-free-disk-mb",
      "1024",
      "--min-free-memory-mb",
      "256",
      "--max-load-per-cpu",
      "0.8",
      "--disk-reserve-mb",
      "512",
      "--memory-reserve-mb",
      "128",
    ],
    { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  const registeredExternal = JSON.parse(registerCli) as RunnerRow;
  assert.equal(registeredExternal.id, "external-1");
  assert.equal(registeredExternal.kind, "temporary");
  assert.equal(registeredExternal.profile, "external-ci");
  assert.equal(registeredExternal.host, "remote-host");
  assert.equal(registeredExternal.workspaceRoot, "/srv/sf-runtime");
  assert.deepEqual(registeredExternal.capabilities.tasks, [
    "explore",
    "decompose",
  ]);
  assert.deepEqual(registeredExternal.measurementLimits, ["memory", "swap"]);
  assert.equal(registeredExternal.margins.maxConcurrentRuns, 2);
  assert.equal(registeredExternal.margins.minFreeDiskMb, 1024);
  assert.equal(registeredExternal.lastSeen, null);
  assert.equal(registeredExternal.health?.status, "stale");
  assert.equal(registeredExternal.health?.ageMs, null);

  const externalMeasuredAt = new Date().toISOString();
  const externalHeartbeat = await client.post<{
    ok: boolean;
    health?: { status: string };
  }>("/api/runners/heartbeat", {
    id: "external-1",
    name: "External Runner",
    kind: "temporary",
    host: "remote-host",
    workspaceRoot: "/srv/sf-runtime",
    totalDiskMb: 20_000,
    freeDiskMb: 12_000,
    totalMemoryMb: 16_384,
    cpuCount: 4,
    load1: 0.2,
    load5: 0.3,
    load15: 0.4,
    activeRuns: 0,
    measuredAt: externalMeasuredAt,
    stage: "normal",
    pending: 0,
    unmeasuredSignals: ["swap", "memory"],
    activeProcesses: 88,
    power: { source: "ac" },
    dependencies: [{ name: "git", status: "ok" }],
    pendingResources: {
      totalCount: 0,
      ownedCount: 0,
      unknownCount: 0,
      approximateBytes: 0,
      oldestAgeSeconds: null,
      byKind: [],
      generatedAt: externalMeasuredAt,
    },
  });
  assert.equal(externalHeartbeat.ok, true);
  assert.equal(externalHeartbeat.health?.status, "healthy");
  const runnersAfterExternal = await client.get<RunnerRow[]>("/api/runners");
  const external = runnersAfterExternal.find(
    (runner) => runner.id === "external-1",
  );
  assert(external);
  assert.equal(external.profile, "external-ci");
  assert.equal(external.kind, "temporary");
  assert.deepEqual(external.measurementLimits, ["memory", "swap"]);
  assert.equal(external.metrics.availableMemoryMb, undefined);
  assert.deepEqual(external.metrics.unmeasuredSignals, ["memory", "swap"]);
  assert.equal(external.metrics.activeProcesses, 88);
  assert.equal(external.health?.status, "healthy");

  const cliRunners = execFileSync(
    process.execPath,
    ["apps/cli/src/index.ts", "runners"],
    { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  assert(cliRunners.includes("external-1"));
  assert(cliRunners.includes("External Runner"));
  assert(cliRunners.includes("external-ci"));
  assert(cliRunners.includes("temporary"));
  assert(cliRunners.includes("healthy"));
  assert(cliRunners.includes("memory"));
  assert(cliRunners.includes("swap"));
  const cliStatus = execFileSync(
    process.execPath,
    ["apps/cli/src/index.ts", "status"],
    { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  assert(cliStatus.includes("perfil pilot-local"));
  assert(cliStatus.includes("perfil external-ci (temporary)"));
  assert(cliStatus.includes("saúde healthy"));
  assert(cliStatus.includes("Limitações:"));
  assert(cliStatus.includes("memory"));
  assert(cliStatus.includes("swap"));
  const cliStatusJson = JSON.parse(
    execFileSync(
      process.execPath,
      ["apps/cli/src/index.ts", "status", "--json"],
      { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    ),
  ) as { runners: RunnerRow[] };
  const externalJson = cliStatusJson.runners.find(
    (runner) => runner.id === "external-1",
  );
  assert(externalJson);
  assert.equal(externalJson.profile, "external-ci");
  assert.deepEqual(externalJson.measurementLimits, ["memory", "swap"]);
  assert.equal(externalJson.health?.status, "healthy");

  const local = scanInventory(
    join(root, "runtime"),
    new Date(),
    databaseAdapter,
  );
  assert(
    local.unknown.some(
      (resource) =>
        resource.path === unknownDir &&
        resource.owner === "unknown" &&
        resource.reasons?.join(" ").includes("manifest missing"),
    ),
  );
  assert(
    local.unknown.some(
      (resource) =>
        resource.kind === "database" &&
        resource.name === legacyDb &&
        resource.owner === "unknown" &&
        resource.reasons?.join(" ").includes("not proven"),
    ),
  );
  assert(
    !local.owned.some(
      (resource) =>
        resource.kind === "database" &&
        (resource.name === legacyDb ||
          resource.name === ownedDbRunName ||
          resource.name === blockedDbRunName),
    ),
  );
  assert(local.owned.every((resource) => resource.path !== unknownDir));
  const recoveryOwned = local.owned.filter((resource) =>
    resource.path?.startsWith(join(root, "runtime", "recovery")),
  );
  assert(recoveryOwned.length >= 1);
  assert(
    recoveryOwned.every(
      (resource) =>
        resource.owner === "factory" &&
        resource.reasons?.some((reason) =>
          reason.includes("preserved for manual recovery"),
        ),
    ),
  );
  assert(
    local.owned.some(
      (resource) =>
        resource.kind === "local-service" &&
        resource.path === join(runtime(serviceRun.id), "service") &&
        resource.reasons?.some((reason) =>
          reason.includes("runtime directory remains"),
        ),
    ),
  );
  assert.equal(existsSync(unknownMarker), true);
  assert.equal(readFileSync(unknownMarker, "utf8"), unknownContent);
  assert.equal(databaseExists(legacyDb), true);

  // Shared resources: invalid keys reject with 400 and never echo secrets.
  const invalidResponse = await fetch(`${url}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      projectId: "fixture",
      ticketRef: "invalid-resource",
      task: "explore",
      prompt: "read",
      requirements: {
        diskMb: 1,
        memoryMb: 1,
        cpuCores: 0.1,
        sharedResources: ["postgres://user:supersecret@host/db"],
      },
    }),
  });
  assert.equal(invalidResponse.status, 400);
  const invalidText = await invalidResponse.text();
  assert(!invalidText.includes("supersecret"));

  const unscopedPort = await fetch(`${url}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      projectId: "fixture",
      ticketRef: "unscoped-port",
      task: "explore",
      prompt: "read",
      requirements: {
        diskMb: 1,
        memoryMb: 1,
        cpuCores: 0.1,
        sharedResources: ["port:5432"],
      },
    }),
  });
  assert.equal(unscopedPort.status, 400);
  const wrongProject = await fetch(`${url}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      projectId: "fixture",
      ticketRef: "wrong-project-key",
      task: "explore",
      prompt: "read",
      requirements: {
        diskMb: 1,
        memoryMb: 1,
        cpuCores: 0.1,
        sharedResources: ["project:other/migration:102"],
      },
    }),
  });
  assert.equal(wrongProject.status, 400);

  // Shared resources: declared keys are normalized and deduplicated.
  const declared = await create("declared-resource", "explore", 1, {
    sharedResources: [
      " Project:Fixture/Declare:1 ",
      "project:fixture/declare:1",
    ],
  });
  assert.deepEqual(declared.requirements.sharedResources, [
    "project:fixture/declare:1",
  ]);
  await status(declared.id, "succeeded");

  // Shared resources: same host/same port conflicts, blocks candidate without runtime.
  const sharedKey = `host:${runnerHost}/port:5432`;
  const secretPrompt = "shared-secret-prompt-value";
  const holder = await create("shared-holder", "explore", 1, {
    sharedResources: [sharedKey],
    prompt: `PROGRESS-RENEW ${secretPrompt}`,
  });
  await status(holder.id, "running");
  const contender = await create("shared-contender", "explore", 1, {
    sharedResources: [sharedKey],
  });
  await registerRunner("contender", runnerHost);
  const contenderClaim = await client.post<RunView | null>("/api/runs/claim", {
    runnerId: "contender",
  });
  assert.equal(contenderClaim, null);
  await status(contender.id, "blocked");
  const blockedContenderDetail = await detail(contender.id);
  assert(
    blockedContenderDetail.run.error?.includes(sharedKey) &&
      blockedContenderDetail.run.error?.includes(holder.id),
  );
  assert(!existsSync(runtime(contender.id)));
  const activeHeld = (await reservations("state=active")).find(
    (reservation) => reservation.runId === holder.id,
  );
  assert(activeHeld);
  assert.equal(activeHeld.resourceKey, sharedKey);
  assert.equal(activeHeld.runnerId, "fixture");
  assert.equal(activeHeld.state, "active");
  assert(activeHeld.version >= 1);
  assert(activeHeld.acquiredAt);
  assert(activeHeld.expiresAt);
  const holderEvents = (await detail(holder.id)).events;
  const acquiredEvents = holderEvents.filter(
    (event) => event.type === "resource.acquired",
  );
  assert.equal(acquiredEvents.length, 1);
  assert.equal(acquiredEvents[0].data.key, sharedKey);
  assert.equal(acquiredEvents[0].data.runId, holder.id);
  assert.equal(acquiredEvents[0].data.runnerId, "fixture");
  const conflictEvents = blockedContenderDetail.events.filter(
    (event) => event.type === "resource.conflict",
  );
  assert.equal(conflictEvents.length, 1);
  assert.equal(conflictEvents[0].data.key, sharedKey);
  assert.equal(conflictEvents[0].data.runId, contender.id);
  assert.equal(conflictEvents[0].data.conflictingRunId, holder.id);
  await status(holder.id, "succeeded");
  const afterHolder = await reservations("state=all");
  const released = afterHolder.find(
    (reservation) => reservation.runId === holder.id,
  );
  assert(released);
  assert.equal(released.state, "released");
  assert(released.releasedAt);
  assert(
    !afterHolder.some(
      (reservation) =>
        reservation.runId === contender.id || reservation.state === "active",
    ),
  );
  const holderReleasedEvents = (await detail(holder.id)).events.filter(
    (event) => event.type === "resource.released",
  );
  assert.equal(holderReleasedEvents.length, 1);
  assert.equal(holderReleasedEvents[0].data.key, sharedKey);
  assert.equal(holderReleasedEvents[0].data.runId, holder.id);
  assert.equal(holderReleasedEvents[0].data.runnerId, "fixture");
  assert(!JSON.stringify(holderEvents).includes(secretPrompt));
  assert(!JSON.stringify(blockedContenderDetail.events).includes(secretPrompt));

  return { contender };
}

export type SharedResourcesFacts = Awaited<
  ReturnType<typeof verifySharedResources>
>;
