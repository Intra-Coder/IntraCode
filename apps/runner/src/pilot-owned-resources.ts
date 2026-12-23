import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { DeliveryProof, ResourceKind } from "@software-factory/core";
import { defaultRunDatabaseName } from "./database";
import {
  client,
  context,
  contextFile,
  create,
  createdDatabases,
  databaseAdapter,
  databaseExists,
  detail,
  env,
  eventCountFor,
  globalEventCount,
  pilotPgArgs,
  postStatus,
  processes,
  psql,
  psqlValue,
  root,
  type RunnerRow,
  runtime,
  sha256,
  sqlLiteral,
  start,
  status,
  unknownContent,
  unknownDir,
  unknownMarker,
  url,
  wait,
} from "./pilot-harness";
import type { RunSuccessFacts } from "./pilot-run-success";
import {
  type CleanupRecord,
  pathResource,
  readManifest,
  type RunManifest,
  writeManifest,
} from "./runtime";
import { writePersistedEvidence } from "./test-fixtures";

const ownedDbName = (runId: string) => defaultRunDatabaseName(runId);

type SyntheticResource = {
  kind: ResourceKind;
  relativePath: string;
  createdAt: string;
  file?: { name: string; bytes: number };
  missing?: boolean;
};

function createSyntheticRun(
  runId: string,
  resources: SyntheticResource[],
  options: {
    deliveryProof?: DeliveryProof | null;
    cleanup?: CleanupRecord;
  } = {},
) {
  const runRoot = join(root, "runtime", "runs", runId);
  mkdirSync(join(runRoot, "evidence"), { recursive: true });
  const entries = resources.map((resource) => {
    const target = join(runRoot, resource.relativePath);
    if (!resource.missing) {
      mkdirSync(target, { recursive: true });
      if (resource.file) {
        writeFileSync(
          join(target, resource.file.name),
          "x".repeat(resource.file.bytes),
        );
      }
    }
    return pathResource(
      resource.kind,
      runId,
      runRoot,
      resource.relativePath,
      resource.createdAt,
    );
  });
  const manifest: RunManifest = writeManifest({
    version: 1,
    runnerId: "fixture",
    owner: "factory",
    runId,
    projectId: "fixture",
    repoPath: join(root, "repo"),
    runRoot,
    worktreePath: join(runRoot, "worktree"),
    phase: "cleanup-deferred",
    synced: true,
    baseCommit: null,
    process: null,
    artifacts: writePersistedEvidence(runRoot),
    deliveryProof:
      options.deliveryProof === undefined
        ? {
            artifactPersisted: true,
            changesPresent: false,
            commitPersisted: false,
            bundlePersisted: false,
          }
        : options.deliveryProof,
    resources: entries,
    ...(options.cleanup ? { cleanup: options.cleanup } : {}),
    createdAt: new Date().toISOString(),
    updatedAt: "",
  });
  return { runRoot, manifest };
}

export async function verifyOwnedResources(
  input: Pick<RunSuccessFacts, "success">,
) {
  const { success } = input;
  let ownedDbRunName = "";
  let blockedDbRunName = "";
  // Orchestrator crash during a Run: restarting with the same PostgreSQL
  // rehydrates Runs, reservations, artifacts and events; delivery and sync
  // remain idempotent. Use a longer Harness timeout so the process survives
  // the crash/restart window.
  processes.runner.kill("SIGKILL");
  await wait(async () => processes.runner?.signalCode === "SIGKILL");
  processes.runner = start("runner", { FACTORY_OPENCODE_TIMEOUT_MS: "15000" });
  const rehydratedBefore = globalEventCount("orchestrator.rehydrated");
  const orchCrash = await create("ORCH_CRASH");
  await wait(async () => {
    const current = await detail(orchCrash.id);
    return (
      current.run.status === "running" &&
      current.events.some((event) => event.type === "model.attempt") &&
      existsSync(contextFile(orchCrash.id)) &&
      existsSync(join(runtime(orchCrash.id), "tmp", "1.jsonl"))
    );
  });
  const orchBefore = await detail(orchCrash.id);
  assert.equal(orchBefore.run.status, "running");
  assert(orchBefore.run.result?.baseCommit);
  const orchAttemptCountBefore = Number(
    psqlValue(
      `SELECT cardinality(attempts) FROM runs WHERE id = ${sqlLiteral(orchCrash.id)}`,
    ),
  );
  const orchAttemptsBefore = psqlValue(
    `SELECT array_to_json(attempts)::text FROM runs WHERE id = ${sqlLiteral(orchCrash.id)}`,
  );
  assert(orchAttemptCountBefore >= 1);
  const orchContextBefore = await context(orchCrash.id);
  assert.equal(orchContextBefore.available, true);
  assert.equal(orchContextBefore.finalized, false);
  assert.equal(orchContextBefore.checksum, sha256(orchContextBefore.content!));
  assert(orchBefore.events.some((event) => event.type === "context.packaged"));
  processes.api.kill("SIGKILL");
  await wait(
    async () =>
      processes.api.exitCode !== null || processes.api.signalCode !== null,
  );
  processes.api = start("orchestrator");
  await wait(() =>
    client.get("/health").then(
      () => true,
      () => false,
    ),
  );
  assert.equal(
    globalEventCount("orchestrator.rehydrated"),
    rehydratedBefore + 1,
  );
  const rehydratedData = JSON.parse(
    psqlValue(
      "SELECT data::text FROM events WHERE run_id IS NULL AND type = 'orchestrator.rehydrated' ORDER BY id DESC LIMIT 1",
    ),
  ) as Record<string, unknown>;
  for (const key of [
    "runs",
    "activeRuns",
    "attempts",
    "artifacts",
    "events",
    "projects",
    "runners",
  ]) {
    assert.equal(
      typeof rehydratedData[key],
      "number",
      `orchestrator.rehydrated.${key} must be a count`,
    );
  }
  assert((rehydratedData.runs as number) >= 1);
  assert((rehydratedData.activeRuns as number) >= 1);
  assert((rehydratedData.attempts as number) >= orchAttemptCountBefore);
  assert((rehydratedData.artifacts as number) >= 1);
  assert((rehydratedData.events as number) >= 1);
  assert((rehydratedData.projects as number) >= 2);
  assert((rehydratedData.runners as number) >= 1);
  assert(!JSON.stringify(rehydratedData).includes("TOP_SECRET"));
  assert.equal(
    Number(
      psqlValue(
        `SELECT cardinality(attempts) FROM runs WHERE id = ${sqlLiteral(orchCrash.id)}`,
      ),
    ),
    orchAttemptCountBefore,
  );
  assert.equal(
    psqlValue(
      `SELECT array_to_json(attempts)::text FROM runs WHERE id = ${sqlLiteral(orchCrash.id)}`,
    ),
    orchAttemptsBefore,
  );
  const orchAfterRestart = await detail(orchCrash.id);
  assert.equal(orchAfterRestart.run.status, "running");
  assert.equal(
    orchAfterRestart.run.result?.baseCommit,
    orchBefore.run.result?.baseCommit,
  );
  assert(
    orchAfterRestart.events.some((event) => event.type === "model.attempt"),
  );
  assert(
    orchAfterRestart.events.some((event) => event.type === "context.packaged"),
  );
  const orchContextAfterRestart = await context(orchCrash.id);
  assert.equal(orchContextAfterRestart.available, true);
  assert.equal(orchContextAfterRestart.checksum, orchContextBefore.checksum);
  assert.equal(orchContextAfterRestart.content, orchContextBefore.content);
  const orchContextArtifact = await client.get<{
    content: string;
    checksum: string;
  }>(`/api/runs/${orchCrash.id}/artifacts/run-context`);
  assert.equal(orchContextArtifact.checksum, orchContextBefore.checksum);
  assert.equal(
    sha256(orchContextArtifact.content),
    orchContextArtifact.checksum,
  );
  const orchCrashToken = (await detail(orchCrash.id)).run.fencingToken;
  const prematureSuccess = await postStatus(
    `/api/runs/${orchCrash.id}/status`,
    {
      runnerId: "fixture",
      fencingToken: orchCrashToken,
      status: "succeeded",
      result: {},
    },
  );
  assert.equal(prematureSuccess.status, 404);
  assert.equal((await detail(orchCrash.id)).run.status, "running");
  await status(orchCrash.id, "succeeded");
  await wait(
    async () => (await detail(orchCrash.id)).context.finalized === true,
  );
  const orchDetail = await detail(orchCrash.id);
  assert.equal(orchDetail.run.status, "succeeded");
  assert.equal(orchDetail.context.available, true);
  assert.equal(orchDetail.context.finalized, true);
  assert.equal(
    orchDetail.events.filter((event) => event.type === "context.finalized")
      .length,
    1,
  );
  assert.equal(
    orchDetail.events.filter((event) => event.type === "cleanup.completed")
      .length,
    1,
  );
  assert.equal(
    orchDetail.events.filter(
      (event) =>
        event.type === "artifact.recorded" && event.data.kind === "report",
    ).length,
    1,
  );
  assert.equal(
    orchDetail.events.filter(
      (event) =>
        event.type === "artifact.recorded" && event.data.kind === "run-summary",
    ).length,
    1,
  );
  const orchReport = await client.get<{ content: string; checksum: string }>(
    `/api/runs/${orchCrash.id}/artifacts/report`,
  );
  assert.equal(sha256(orchReport.content), orchReport.checksum);
  const orchSummary = await client.get<{ content: string; checksum: string }>(
    `/api/runs/${orchCrash.id}/artifacts/run-summary`,
  );
  assert.equal(sha256(orchSummary.content), orchSummary.checksum);
  const orchStatusEvents = orchDetail.events.filter(
    (event) => event.type === "run.succeeded",
  ).length;
  const duplicateStatus = await postStatus(`/api/runs/${orchCrash.id}/status`, {
    runnerId: "fixture",
    fencingToken: orchCrashToken,
    status: "succeeded",
    result: {},
  });
  assert.equal(duplicateStatus.status, 404);
  const orchAfterDuplicate = await detail(orchCrash.id);
  assert.equal(orchAfterDuplicate.run.status, "succeeded");
  assert.equal(
    orchAfterDuplicate.events.filter((event) => event.type === "run.succeeded")
      .length,
    orchStatusEvents,
  );

  // A Run-owned temporary database is observed through its PostgreSQL marker
  // and removed only after persisted delivery and zero active sessions.
  const ownedDbRun = await create("OWNED_DB");
  ownedDbRunName = ownedDbName(ownedDbRun.id);
  createdDatabases.push(ownedDbRunName);
  await status(ownedDbRun.id, "succeeded");
  assert.equal(databaseExists(ownedDbRunName), false);
  const ownedDbManifest = readManifest(runtime(ownedDbRun.id));
  assert(ownedDbManifest);
  assert.equal(ownedDbManifest.phase, "cleaned");
  assert.equal(ownedDbManifest.cleanup?.outcome, "completed");
  const observedDb = ownedDbManifest.resources?.find(
    (resource) =>
      resource.kind === "database" &&
      resource.proof.type === "database" &&
      resource.proof.database === ownedDbRunName,
  );
  assert(observedDb);
  assert(
    observedDb.proof.type === "database" &&
      observedDb.proof.provenance === "postgres-marker" &&
      observedDb.proof.marker === `run:${ownedDbRun.id}`,
  );
  assert(
    ownedDbManifest.cleanup?.resources.some(
      (resource) =>
        resource.kind === "database" &&
        resource.name === ownedDbRunName &&
        resource.outcome === "removed",
    ),
  );
  const ownedDbDetail = await client.get<{
    run: { status: string; result?: Record<string, unknown> };
    events: Array<{ type: string; data?: Record<string, unknown> }>;
  }>(`/api/runs/${ownedDbRun.id}`);
  assert.equal(
    ownedDbDetail.events.filter((event) => event.type === "cleanup.completed")
      .length,
    1,
  );
  assert.deepEqual(
    (ownedDbDetail.run.result as { cleanup?: unknown } | undefined)?.cleanup,
    ownedDbManifest.cleanup,
  );

  // An active PostgreSQL session defers the database (and Run) until it closes.
  const blockedDbRun = await create("BLOCKED_DB");
  blockedDbRunName = ownedDbName(blockedDbRun.id);
  await wait(async () => existsSync(join(root, "blocked-db.ready")));
  assert.equal(
    readFileSync(join(root, "blocked-db.ready"), "utf8"),
    blockedDbRunName,
  );
  processes.blockerProcess = spawn(
    "psql",
    [
      ...pilotPgArgs,
      "-d",
      blockedDbRunName,
      "-X",
      "-q",
      "-At",
      "-c",
      "select pg_sleep(30)",
    ],
    { stdio: "ignore" },
  );
  processes.blockerPid = processes.blockerProcess.pid ?? null;
  assert(
    processes.blockerPid &&
      Number.isSafeInteger(processes.blockerPid) &&
      processes.blockerPid > 1,
  );
  await wait(() => {
    const inspection = databaseAdapter.inspect(blockedDbRunName);
    return Promise.resolve(
      inspection.ok && inspection.exists && inspection.activeConnections > 0,
    );
  });
  writeFileSync(join(root, "blocked-db.go"), "go");
  await wait(async () => {
    const manifest = readManifest(runtime(blockedDbRun.id));
    return (
      manifest?.phase === "cleanup-deferred" &&
      (manifest.cleanup?.deferred.some(
        (resource) =>
          resource.kind === "database" && resource.name === blockedDbRunName,
      ) ??
        false)
    );
  });
  await wait(async () =>
    (
      await client.get<{ events: Array<{ type: string }> }>(
        `/api/runs/${blockedDbRun.id}`,
      )
    ).events.some((event) => event.type === "cleanup.deferred"),
  );
  assert.equal(databaseExists(blockedDbRunName), true);
  assert.equal((await detail(blockedDbRun.id)).run.status, "running");
  const blockedDbManifest = readManifest(runtime(blockedDbRun.id));
  assert(blockedDbManifest);
  assert.equal(blockedDbManifest.cleanup?.outcome, "deferred");
  const deferredDatabase = blockedDbManifest.cleanup?.deferred.find(
    (resource) =>
      resource.kind === "database" && resource.name === blockedDbRunName,
  );
  assert(deferredDatabase);
  assert(deferredDatabase.reasons.join(" ").includes("active"));
  process.kill(processes.blockerPid, "SIGINT");
  await wait(() => {
    const inspection = databaseAdapter.inspect(blockedDbRunName);
    return Promise.resolve(
      !inspection.ok ||
        !inspection.exists ||
        inspection.activeConnections === 0,
    );
  });
  await status(blockedDbRun.id, "succeeded");
  assert.equal(databaseExists(blockedDbRunName), false);
  const reconciledDbManifest = readManifest(runtime(blockedDbRun.id));
  assert(reconciledDbManifest);
  assert.equal(reconciledDbManifest.phase, "cleaned");
  assert.equal(reconciledDbManifest.cleanup?.outcome, "completed");
  assert(
    reconciledDbManifest.cleanup?.resources.some(
      (resource) =>
        resource.kind === "database" &&
        resource.name === blockedDbRunName &&
        resource.outcome === "removed",
    ),
  );
  const reconciledDetail = await client.get<{
    events: Array<{ type: string }>;
  }>(`/api/runs/${blockedDbRun.id}`);
  assert(
    reconciledDetail.events.some((event) => event.type === "cleanup.completed"),
  );

  // TTL expires only eligible resources; final proofs still gate cleanup.
  const oldIso = new Date(Date.now() - 120_000).toISOString();
  const expiredCacheIso = new Date(
    Date.now() - 4 * 60 * 60 * 1000,
  ).toISOString();
  const nowIso = new Date().toISOString();
  const expiryRunId = crypto.randomUUID();
  const expiry = createSyntheticRun(expiryRunId, [
    { kind: "temp-dir", relativePath: "tmp", createdAt: oldIso },
    { kind: "temp-dir", relativePath: "tmp-fresh", createdAt: nowIso },
    {
      kind: "cache",
      relativePath: "cache/vitest",
      createdAt: oldIso,
      file: { name: "data", bytes: 16 },
    },
  ]);
  await wait(async () => {
    const manifest = readManifest(expiry.runRoot);
    return (
      manifest?.cleanup?.removed.some(
        (resource) =>
          resource.kind === "temp-dir" &&
          resource.path === join(expiry.runRoot, "tmp"),
      ) ?? false
    );
  });
  assert(!existsSync(join(expiry.runRoot, "tmp")));
  assert(existsSync(join(expiry.runRoot, "tmp-fresh")));
  assert(existsSync(join(expiry.runRoot, "cache", "vitest")));
  const expiryManifest = readManifest(expiry.runRoot);
  // The host's own load decides which cadence sweeps first; both apply the
  // same TTL and proofs.
  assert(
    ["periodic", "disk-pressure"].includes(
      String(expiryManifest?.cleanup?.trigger),
    ),
  );
  assert(
    expiryManifest?.cleanup?.resources
      .find((resource) => resource.id === "cache:cache/vitest")
      ?.reasons.join(" ")
      .includes("within budget and has not expired"),
  );
  const noProofRunId = crypto.randomUUID();
  const noProof = createSyntheticRun(
    noProofRunId,
    [
      {
        kind: "cache",
        relativePath: "cache/vitest",
        createdAt: expiredCacheIso,
        file: { name: "data", bytes: 16 },
      },
    ],
    { deliveryProof: null },
  );
  await wait(async () => {
    const manifest = readManifest(noProof.runRoot);
    return (
      manifest?.cleanup?.deferred.some(
        (resource) =>
          resource.kind === "cache" &&
          resource.reasons.join(" ").includes("no verified artifact"),
      ) ?? false
    );
  });
  assert(existsSync(join(noProof.runRoot, "cache", "vitest")));

  // Cache budget excess is pending and visible in API/CLI; it is
  // cleaned only after the consumer closes and delivery is persisted.
  const budgetRunId = crypto.randomUUID();
  const budget = createSyntheticRun(budgetRunId, [
    {
      kind: "cache",
      relativePath: "cache/vitest",
      createdAt: nowIso,
      file: { name: "data", bytes: Math.ceil(1.25 * 1024 * 1024) },
    },
  ]);
  const budgetData = join(budget.runRoot, "cache", "vitest", "data");
  const budgetFd = openSync(budgetData, "r");
  try {
    await wait(async () => {
      const manifest = readManifest(budget.runRoot);
      return (
        manifest?.cleanup?.deferred.some((resource) =>
          resource.reasons.join(" ").includes("active consumer"),
        ) ?? false
      );
    });
    await wait(async () => {
      const runners = await client.get<RunnerRow[]>("/api/runners");
      const fixture = runners.find((runner) => runner.id === "fixture");
      return (
        fixture?.metrics?.pendingResources?.cacheBudget?.overBudget === true
      );
    });
    const runnersDuringBudget = await client.get<RunnerRow[]>("/api/runners");
    const fixtureDuringBudget = runnersDuringBudget.find(
      (runner) => runner.id === "fixture",
    );
    assert(fixtureDuringBudget);
    const budgetSummary =
      fixtureDuringBudget.metrics.pendingResources?.cacheBudget;
    assert(budgetSummary);
    assert(budgetSummary.excessBytes > 0);
    assert(budgetSummary.excessCount >= 1);
    const budgetStatus = await client.get<{ runners: RunnerRow[] }>(
      "/api/status",
    );
    assert.equal(
      budgetStatus.runners.find((runner) => runner.id === "fixture")?.metrics
        .pendingResources?.cacheBudget?.overBudget,
      true,
    );
    const budgetCli = execFileSync(
      process.execPath,
      ["apps/cli/src/index.ts", "status"],
      { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    );
    assert(budgetCli.includes("Cache:"));
    assert(budgetCli.includes("excedente"));
  } finally {
    closeSync(budgetFd);
  }
  await wait(async () => {
    const manifest = readManifest(budget.runRoot);
    return manifest?.cleanup?.outcome === "completed";
  });
  assert(!existsSync(join(budget.runRoot, "cache", "vitest")));
  await wait(async () => {
    const runners = await client.get<RunnerRow[]>("/api/runners");
    const fixture = runners.find((runner) => runner.id === "fixture");
    return (
      fixture?.metrics?.pendingResources?.cacheBudget?.overBudget === false
    );
  });

  // Restart resumes cleanup of a valid manifest with a partial outcome once,
  // without duplicating terminal outcomes or events.
  processes.runner.kill();
  await wait(
    async () =>
      processes.runner?.exitCode !== null ||
      processes.runner?.signalCode !== null,
  );
  const resumeRunId = crypto.randomUUID();
  const resumeRoot = join(root, "runtime", "runs", resumeRunId);
  const resumeRemoved = {
    id: "cache:cache/vitest",
    kind: "cache" as const,
    path: join(resumeRoot, "cache", "vitest"),
    outcome: "removed" as const,
    reasons: ["ownership proven; delivery persisted; no active consumers"],
    freedBytes: 42,
    recordedAt: "2026-12-17T10:00:00.000Z",
  };
  const resumeDeferred = {
    id: "temp-dir:tmp",
    kind: "temp-dir" as const,
    path: join(resumeRoot, "tmp"),
    outcome: "deferred" as const,
    reasons: ["resource has not expired"],
    freedBytes: 0,
    recordedAt: "2026-12-17T10:00:00.000Z",
  };
  const resume = createSyntheticRun(
    resumeRunId,
    [
      { kind: "temp-dir", relativePath: "tmp", createdAt: oldIso },
      {
        kind: "cache",
        relativePath: "cache/vitest",
        createdAt: oldIso,
        missing: true,
      },
    ],
    {
      cleanup: {
        outcome: "deferred",
        trigger: "periodic",
        evaluatedAt: "2026-12-17T10:00:00.000Z",
        reasons: ["resource has not expired"],
        freedBytes: 42,
        resources: [resumeRemoved, resumeDeferred],
        removed: [resumeRemoved],
        preserved: [],
        deferred: [resumeDeferred],
        worktreeRemoved: true,
      },
    },
  );
  processes.runner = start("runner");
  await wait(async () => {
    const manifest = readManifest(resume.runRoot);
    return manifest?.cleanup?.outcome === "completed";
  });
  assert(!existsSync(join(resume.runRoot, "tmp")));
  const resumedManifest = readManifest(resume.runRoot);
  assert(
    resumedManifest?.cleanup?.removed.some(
      (resource) => resource.id === "temp-dir:tmp",
    ),
  );
  const preservedOutcome = resumedManifest?.cleanup?.removed.find(
    (resource) => resource.id === "cache:cache/vitest",
  );
  assert.equal(preservedOutcome?.freedBytes, 42);
  assert.equal(preservedOutcome?.recordedAt, "2026-12-17T10:00:00.000Z");
  const resumeEventSql = () => eventCountFor(resumeRunId, "cleanup.completed");
  await wait(async () => resumeEventSql() === 1);
  const resumeCleanupSnapshot = JSON.stringify(resumedManifest?.cleanup);
  processes.runner.kill();
  await wait(
    async () =>
      processes.runner?.exitCode !== null ||
      processes.runner?.signalCode !== null,
  );
  processes.runner = start("runner");
  await Bun.sleep(700);
  assert.equal(resumeEventSql(), 1);
  assert.equal(
    JSON.stringify(readManifest(resume.runRoot)?.cleanup),
    resumeCleanupSnapshot,
  );

  // Disk pressure triggers the same cleanup policy and proofs without
  // bypassing TTL eligibility, persistence or ownership.
  processes.runner.kill();
  await wait(
    async () =>
      processes.runner?.exitCode !== null ||
      processes.runner?.signalCode !== null,
  );
  const pressureRunId = crypto.randomUUID();
  const pressure = createSyntheticRun(pressureRunId, [
    { kind: "temp-dir", relativePath: "tmp", createdAt: oldIso },
    { kind: "temp-dir", relativePath: "tmp-fresh", createdAt: nowIso },
  ]);
  const pressureNoProofId = crypto.randomUUID();
  const pressureNoProof = createSyntheticRun(
    pressureNoProofId,
    [
      {
        kind: "cache",
        relativePath: "cache/vitest",
        createdAt: expiredCacheIso,
        file: { name: "data", bytes: 16 },
      },
    ],
    { deliveryProof: null },
  );
  processes.runner = start("runner", {
    FACTORY_CLEANUP_INTERVAL_MS: "600000",
    FACTORY_CLEANUP_DISK_PRESSURE_MB: "999999999",
    FACTORY_OPENCODE_TIMEOUT_MS: "15000",
  });
  await wait(async () => {
    const manifest = readManifest(pressure.runRoot);
    return (
      manifest?.cleanup?.trigger === "disk-pressure" &&
      manifest.cleanup.outcome === "deferred"
    );
  });
  assert(!existsSync(join(pressure.runRoot, "tmp")));
  assert(existsSync(join(pressure.runRoot, "tmp-fresh")));
  const pressureManifest = readManifest(pressure.runRoot);
  assert(pressureManifest?.cleanup?.trigger === "disk-pressure");
  assert(
    pressureManifest?.cleanup?.removed.some(
      (resource) =>
        resource.kind === "temp-dir" &&
        resource.path === join(pressure.runRoot, "tmp"),
    ),
  );
  assert(
    pressureManifest?.cleanup?.deferred.some(
      (resource) =>
        resource.path === join(pressure.runRoot, "tmp-fresh") &&
        resource.reasons.join(" ").includes("not expired"),
    ),
  );
  await wait(async () => {
    const manifest = readManifest(pressureNoProof.runRoot);
    return manifest?.cleanup?.trigger === "disk-pressure";
  });
  assert(existsSync(join(pressureNoProof.runRoot, "cache", "vitest")));
  assert(
    readManifest(pressureNoProof.runRoot)?.cleanup?.deferred.some((resource) =>
      resource.reasons.join(" ").includes("no verified artifact"),
    ),
  );
  assert.equal(existsSync(unknownMarker), true);
  assert.equal(readFileSync(unknownMarker, "utf8"), unknownContent);

  // Host loss: kill the Runner, remove its runtime root and restart. The
  // active Run cannot be recovered locally and is reconciled as failed with
  // Recovery evidence, without false success or cleanup; persisted artifacts
  // stay recoverable from PostgreSQL with verified checksums.
  const hostLoss = await create("HOST_LOSS");
  await wait(async () => {
    const manifest = readManifest(runtime(hostLoss.id));
    return (
      manifest?.phase === "running" &&
      existsSync(contextFile(hostLoss.id)) &&
      existsSync(join(runtime(hostLoss.id), "tmp", "1.jsonl"))
    );
  });
  await status(hostLoss.id, "running");
  assert(existsSync(join(runtime(hostLoss.id), "worktree")));
  const hostReportContent = "persisted before host loss\n";
  const hostReportChecksum = sha256(hostReportContent);
  const hostLossToken = (await detail(hostLoss.id)).run.fencingToken;
  await client.post(`/api/runs/${hostLoss.id}/artifacts`, {
    runnerId: "fixture",
    fencingToken: hostLossToken,
    kind: "report",
    path: "deliverable.md",
    content: hostReportContent,
    checksum: hostReportChecksum,
    metadata: {},
  });
  const hostProbeContent = "probe before host loss\n";
  await client.post(`/api/runs/${hostLoss.id}/artifacts`, {
    runnerId: "fixture",
    fencingToken: hostLossToken,
    kind: "probe",
    path: "probe.txt",
    content: hostProbeContent,
    checksum: sha256(hostProbeContent),
    metadata: {},
  });
  processes.runner!.kill("SIGKILL");
  await wait(async () => processes.runner!.signalCode === "SIGKILL");
  rmSync(runtime(hostLoss.id), { recursive: true, force: true });
  mkdirSync(unknownDir, { recursive: true });
  writeFileSync(unknownMarker, unknownContent);
  processes.runner = start("runner", { FACTORY_OPENCODE_TIMEOUT_MS: "15000" });
  await status(hostLoss.id, "failed");
  await wait(
    async () => (await detail(hostLoss.id)).context.finalized === true,
  );
  const hostDetail = await detail(hostLoss.id);
  assert.equal(hostDetail.run.status, "failed");
  assert(hostDetail.run.error?.toLowerCase().includes("recovery"));
  const hostResult = hostDetail.run.result as Record<string, any>;
  assert.equal(hostResult.reason, "recovery");
  assert.equal(hostResult.recovery.reason, "host-loss");
  assert.equal(hostResult.recovery.manifestValid, false);
  assert.equal(hostResult.recovery.runtimeAvailable, false);
  assert.equal(hostResult.recovery.worktreePreserved, false);
  assert(hostResult.recovery.missing.includes("manifest"));
  assert(hostResult.recovery.missing.includes("runtime"));
  assert.notEqual(hostResult.cleanup?.outcome, "completed");
  assert.equal(hostResult.delivery?.state, undefined);
  assert(!existsSync(runtime(hostLoss.id)));
  const hostEventTypes = hostDetail.events.map((event) => event.type);
  for (const type of [
    "host.lost",
    "recovery.preserved",
    "artifact.verified",
    "run.reconciled",
  ]) {
    assert(hostEventTypes.includes(type), `missing event ${type}`);
  }
  assert.equal(
    hostEventTypes.filter((type) => type === "cleanup.completed").length,
    0,
  );
  assert(
    hostDetail.events.some(
      (event) =>
        event.type === "artifact.verified" &&
        event.data.kind === "report" &&
        event.data.verified === true,
    ),
  );
  assert(
    hostDetail.events.some(
      (event) =>
        event.type === "artifact.verified" &&
        event.data.kind === "run-summary" &&
        event.data.verified === false &&
        event.data.reason === "absent",
    ),
  );
  assert.equal(hostDetail.context.available, true);
  assert.equal(hostDetail.context.finalized, true);
  const hostContextEnvelope = await context(hostLoss.id);
  assert.notEqual(hostContextEnvelope.context?.delivery?.state, "persisted");
  assert.notEqual(hostContextEnvelope.context?.cleanup?.state, "cleaned");
  const hostReport = await client.get<{ content: string; checksum: string }>(
    `/api/runs/${hostLoss.id}/artifacts/report`,
  );
  assert.equal(hostReport.content, hostReportContent);
  assert.equal(hostReport.checksum, hostReportChecksum);
  assert.equal(sha256(hostReport.content), hostReportChecksum);
  assert.equal(
    (await fetch(`${url}/api/runs/${hostLoss.id}/artifacts/run-summary`))
      .status,
    404,
  );
  const hostContextArtifact = await client.get<{
    content: string;
    checksum: string;
  }>(`/api/runs/${hostLoss.id}/artifacts/run-context`);
  assert.equal(
    sha256(hostContextArtifact.content),
    hostContextArtifact.checksum,
  );
  const successReportAfterHostLoss = await client.get<{
    content: string;
    checksum: string;
  }>(`/api/runs/${success.id}/artifacts/report`);
  assert.equal(
    sha256(successReportAfterHostLoss.content),
    successReportAfterHostLoss.checksum,
  );
  const successSummaryAfterHostLoss = await client.get<{
    content: string;
    checksum: string;
  }>(`/api/runs/${success.id}/artifacts/run-summary`);
  assert.equal(
    sha256(successSummaryAfterHostLoss.content),
    successSummaryAfterHostLoss.checksum,
  );
  psql(
    `UPDATE artifacts SET content = content || ' ' WHERE run_id='${hostLoss.id}' AND kind='report'`,
  );
  assert.equal(
    (await fetch(`${url}/api/runs/${hostLoss.id}/artifacts/report`)).status,
    404,
  );
  assert.equal(existsSync(unknownMarker), true);
  assert.equal(readFileSync(unknownMarker, "utf8"), unknownContent);

  return { ownedDbRunName, blockedDbRunName };
}

export type OwnedResourcesFacts = Awaited<
  ReturnType<typeof verifyOwnedResources>
>;
