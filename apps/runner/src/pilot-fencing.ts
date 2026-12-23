import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RunnerOffer } from "@software-factory/core";
import type { CapacityLeasesFacts } from "./pilot-capacity-leases";
import {
  type CapacityRow,
  claim,
  claimOffer,
  cli,
  client,
  confirmOffer,
  create,
  detail,
  ensureHealthyRunner,
  extraRunners,
  heartbeatSnapshot,
  models,
  pilotLockPort,
  rawArtifact,
  rawArtifactWithContent,
  rawEvent,
  rawPermit,
  rawProgress,
  rawStatus,
  refreshRunner,
  reservations,
  root,
  type RunHolderView,
  type RunnerRow,
  type RunView,
  setStatus,
  startWith,
  status,
  url,
  wait,
} from "./pilot-harness";
import { verifyFencingReviewFixes } from "./pilot-review-fixes";
import { readManifest } from "./runtime";

async function verifyExpiredCapacityEventAuthority(): Promise<void> {
  // An expired capacity reservation also rejects execution events atomically:
  // no event is persisted and progress_seq does not advance.
  const capacityEventExpiryRun = await create(
    "CAPACITY-EVENT-EXPIRED",
    "explore",
    1,
    {
      projectId: "fixture-capacity-ttl",
      prompt: "capacity-event-secret",
    },
  );
  const capacityEventExpiryClaim = await claim("capacity-ttl-runner");
  assert.equal(capacityEventExpiryClaim?.id, capacityEventExpiryRun.id);
  await Bun.sleep(1700);
  const expiredEventResponse = await fetch(
    `${url}/api/runs/${capacityEventExpiryRun.id}/events`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId: "capacity-ttl-runner",
        type: "model.failed",
        data: { model: "fixture/model#low", reason: "EXPIRED-EVENT-MARKER" },
      }),
    },
  );
  assert.equal(expiredEventResponse.status, 409);
  assert((await expiredEventResponse.text()).includes("reconcil"));
  const capacityEventExpiryDetail = await detail(capacityEventExpiryRun.id);
  assert.equal(capacityEventExpiryDetail.run.status, "blocked");
  assert.equal(
    capacityEventExpiryDetail.run.result?.reason,
    "capacity-reservation-expired",
  );
  assert.equal(capacityEventExpiryDetail.run.progressSeq ?? 0, 0);
  assert(
    !capacityEventExpiryDetail.events.some(
      (event) =>
        event.type === "model.failed" &&
        event.data.reason === "EXPIRED-EVENT-MARKER",
    ),
  );
  assert(
    capacityEventExpiryDetail.events.some(
      (event) => event.type === "capacity.expired",
    ),
  );
}

export async function verifyFencingTokens(
  input: Pick<CapacityLeasesFacts, "capacityRows">,
) {
  const { capacityRows } = input;
  const capacityExpiredRun = await create("capacity-expired", "explore", 1, {
    projectId: "fixture-capacity-ttl",
    prompt: "capacity-ttl-secret-prompt",
  });
  const capacityExpiredClaim = await claim("capacity-ttl-runner");
  assert.equal(capacityExpiredClaim?.id, capacityExpiredRun.id);
  const capacityInitial = (
    await capacityRows(capacityExpiredRun.id, "active")
  )[0]!;
  assert.equal(capacityInitial.version, 1);
  assert.equal(capacityInitial.ttlMs, 1500);
  await Bun.sleep(1700);
  // Run detail reconciles before reading, so the first response is closed.
  const capacityExpiredFirstDetail = await detail(capacityExpiredRun.id);
  assert.equal(capacityExpiredFirstDetail.run.status, "blocked");
  assert.equal(
    capacityExpiredFirstDetail.run.result?.reason,
    "capacity-reservation-expired",
  );
  await wait(async () => {
    await capacityRows(capacityExpiredRun.id);
    return (await detail(capacityExpiredRun.id)).run.status === "blocked";
  });
  const capacityExpiredDetail = await detail(capacityExpiredRun.id);
  assert.equal(capacityExpiredDetail.run.status, "blocked");
  assert.equal(
    capacityExpiredDetail.run.result?.reason,
    "capacity-reservation-expired",
  );
  assert(capacityExpiredDetail.run.error?.includes("capacity reservation"));
  assert(capacityExpiredDetail.run.error?.includes("reconcil"));
  const capacityExpiredRow = (await capacityRows(capacityExpiredRun.id))[0]!;
  assert.equal(capacityExpiredRow.state, "expired");
  assert(capacityExpiredRow.expiredAt);
  const capacityExpiredFilter = await capacityRows(
    capacityExpiredRun.id,
    "expired",
  );
  assert.equal(capacityExpiredFilter.length, 1);
  assert.equal(capacityExpiredFilter[0]?.id, capacityExpiredRow.id);
  assert.equal((await capacityRows(capacityExpiredRun.id, "active")).length, 0);
  assert.equal(capacityExpiredRow.version, 1);
  assert.equal(capacityExpiredRow.expiresAt, capacityInitial.expiresAt);
  const capacityExpiredEvents = capacityExpiredDetail.events;
  assert.equal(
    capacityExpiredEvents.filter((event) => event.type === "capacity.expired")
      .length,
    1,
  );
  assert.equal(
    capacityExpiredEvents.filter(
      (event) => event.type === "capacity.reconciled",
    ).length,
    1,
  );
  assert(
    capacityExpiredEvents.some(
      (event) =>
        event.type === "capacity.reconciled" &&
        event.data.action === "blocked" &&
        event.data.reason === "capacity-reservation-expired",
    ),
  );
  assert.equal(
    capacityExpiredEvents.filter((event) => event.type === "capacity.renewed")
      .length,
    0,
  );
  assert(capacityExpiredEvents.some((event) => event.type === "run.blocked"));
  assert(
    !JSON.stringify(capacityExpiredEvents).includes(
      "capacity-ttl-secret-prompt",
    ),
  );
  const rejectedCapacityRunning = await rawStatus(
    capacityExpiredRun.id,
    "capacity-ttl-runner",
    "running",
  );
  assert.equal(rejectedCapacityRunning.status, 409);
  assert((await rejectedCapacityRunning.text()).includes("reconcil"));
  const rejectedCapacitySucceeded = await rawStatus(
    capacityExpiredRun.id,
    "capacity-ttl-runner",
    "succeeded",
  );
  assert.equal(rejectedCapacitySucceeded.status, 409);
  const rejectedCapacityArtifact = await rawArtifact(
    capacityExpiredRun.id,
    "capacity-ttl-runner",
    "report",
  );
  assert.equal(rejectedCapacityArtifact.status, 409);
  assert.equal(
    (await detail(capacityExpiredRun.id)).artifacts.filter(
      (artifact) => artifact.kind !== "run-context",
    ).length,
    0,
  );
  const rejectedCapacityPermit = await fetch(
    `${url}/api/runs/${capacityExpiredRun.id}/permit`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId: "capacity-ttl-runner",
        fencingToken: capacityExpiredClaim.fencingToken,
        available: models,
        attempted: [],
      }),
    },
  );
  assert.equal(rejectedCapacityPermit.status, 409);
  assert((await rejectedCapacityPermit.text()).includes("reconcil"));
  const rejectedCapacityProgress = await rawProgress(
    capacityExpiredRun.id,
    "capacity-ttl-runner",
    { kind: "harness-output", seq: 1 },
  );
  assert.equal(rejectedCapacityProgress.status, 409);
  assert.equal((await capacityRows(capacityExpiredRun.id))[0]?.version, 1);
  for (let index = 0; index < 3; index++) {
    await capacityRows(capacityExpiredRun.id);
    await detail(capacityExpiredRun.id);
  }
  const capacityExpiredEventsAfter = (await detail(capacityExpiredRun.id))
    .events;
  assert.equal(
    capacityExpiredEventsAfter.filter(
      (event) => event.type === "capacity.expired",
    ).length,
    1,
  );
  assert.equal(
    capacityExpiredEventsAfter.filter(
      (event) => event.type === "capacity.reconciled",
    ).length,
    1,
  );
  const capacityReuseRun = await create("capacity-reuse", "explore", 1, {
    projectId: "fixture-capacity-ttl",
  });
  const capacityReuseClaim = await claim("capacity-ttl-runner");
  assert.equal(capacityReuseClaim?.id, capacityReuseRun.id);
  const capacityReuseRow = (
    await capacityRows(capacityReuseRun.id, "active")
  )[0]!;
  assert.equal(capacityReuseRow.state, "active");
  await setStatus(capacityReuseRun.id, "capacity-ttl-runner", "cancelled");
  await status(capacityReuseRun.id, "cancelled");
  assert.equal((await capacityRows(capacityReuseRun.id))[0]?.state, "released");
  assert.equal((await detail(capacityExpiredRun.id)).run.status, "blocked");
  const capacityHistoryHeartbeat = await client.post<{
    capacityReservations?: CapacityRow[];
    pendingCapacityReservations?: number;
  }>("/api/runners/heartbeat", {
    ...heartbeatSnapshot("capacity-ttl-runner", "capacity-ttl-host"),
    name: "Capacity capacity-ttl-runner",
    kind: "temporary",
    workspaceRoot: join(root, "runtime-capacity-ttl-runner"),
  });
  assert.equal(capacityHistoryHeartbeat.pendingCapacityReservations, 0);
  assert.equal((capacityHistoryHeartbeat.capacityReservations ?? []).length, 0);

  await verifyExpiredCapacityEventAuthority();

  // Real Runner: crash, capacity reservation expiry, preserved dirty work and
  // a new Run reusing the released capacity. Then a silent Harness loses
  // execution authority when its capacity reservation expires.
  await client.post("/api/projects", {
    id: "fixture-capacity-runner",
    name: "fixture-capacity-runner",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["capacity-real-profile"],
      maxConcurrentRuns: 1,
      // 4s capacity TTL on a real Runner leaves room for setup and artifact
      // upload on slower hosts while a silent Harness still expires.
      capacityReservationTtlMs: 4000,
    },
  });
  const capacityRealRoot = join(root, "runtime-capacity-real");
  const capacityRealEnv = {
    FACTORY_RUNNER_ID: "capacity-real",
    FACTORY_RUNNER_NAME: "Capacity Real",
    FACTORY_RUNNER_PROFILE: "capacity-real-profile",
    FACTORY_RUNNER_HOST: "capacity-real-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_WORKSPACE_ROOT: capacityRealRoot,
    FACTORY_LOCK_PORT: String(pilotLockPort + 3),
    FACTORY_RUNNER_MARGINS: JSON.stringify({
      maxConcurrentRuns: 1,
      maxLoadPerCpu: 1000,
    }),
    FACTORY_OPENCODE_TIMEOUT_MS: "10000",
  };
  let capacityReal = startWith("runner", capacityRealEnv);
  extraRunners.push(capacityReal);
  await wait(async () => {
    const current = await client.get<RunnerRow[]>("/api/runners");
    const entry = current.find((runner) => runner.id === "capacity-real");
    return (
      entry?.health?.status === "healthy" &&
      !entry.reconciliationRequired &&
      entry.profile === "capacity-real-profile"
    );
  });
  const capacityCrashRun = await create("CAPACITY-CRASH", "explore", 1, {
    projectId: "fixture-capacity-runner",
    prompt: "capacity-crash-secret-prompt",
  });
  const capacityCrashWorktree = join(
    capacityRealRoot,
    "runs",
    capacityCrashRun.id,
    "worktree",
  );
  await wait(
    async () =>
      existsSync(join(capacityCrashWorktree, "capacity-crash-dirty.txt")) &&
      existsSync(join(capacityCrashWorktree, "capacity-crash.pid")),
  );
  capacityReal.kill("SIGKILL");
  await wait(async () => capacityReal.signalCode === "SIGKILL");
  await wait(async () => {
    await capacityRows(capacityCrashRun.id);
    return (await detail(capacityCrashRun.id)).run.status === "blocked";
  });
  const capacityCrashDetail = await detail(capacityCrashRun.id);
  assert.equal(
    capacityCrashDetail.run.result?.reason,
    "capacity-reservation-expired",
  );
  assert(capacityCrashDetail.run.error?.includes("reconcil"));
  assert(
    capacityCrashDetail.events.some(
      (event) => event.type === "capacity.expired",
    ),
  );
  assert(
    capacityCrashDetail.events.some(
      (event) => event.type === "capacity.reconciled",
    ),
  );
  assert(
    !JSON.stringify(capacityCrashDetail.events).includes(
      "capacity-crash-secret-prompt",
    ),
  );
  const capacityCrashRow = (await capacityRows(capacityCrashRun.id))[0]!;
  assert.equal(capacityCrashRow.state, "expired");
  assert(capacityCrashRow.expiredAt);
  assert.equal(
    readFileSync(
      join(capacityCrashWorktree, "capacity-crash-dirty.txt"),
      "utf8",
    ),
    "dirty\n",
  );
  capacityReal = startWith("runner", capacityRealEnv);
  extraRunners.push(capacityReal);
  await wait(async () => {
    const current = await client.get<RunnerRow[]>("/api/runners");
    const entry = current.find((runner) => runner.id === "capacity-real");
    return (
      entry?.health?.status === "healthy" &&
      !entry.reconciliationRequired &&
      (readManifest(join(capacityRealRoot, "runs", capacityCrashRun.id))
        ?.synced ?? false) === true
    );
  });
  const capacityCrashManifest = readManifest(
    join(capacityRealRoot, "runs", capacityCrashRun.id),
  );
  assert(capacityCrashManifest);
  assert.notEqual(capacityCrashManifest.phase, "cleaned");
  assert.notEqual(capacityCrashManifest.outcome?.status, "succeeded");
  assert(existsSync(join(capacityCrashWorktree, "capacity-crash-dirty.txt")));
  const capacityReplacementRun = await create("CAPACITY-OK", "explore", 1, {
    projectId: "fixture-capacity-runner",
  });
  await status(capacityReplacementRun.id, "succeeded");
  const capacityReplacementDetail = await detail(capacityReplacementRun.id);
  assert.equal(capacityReplacementDetail.run.assignedRunner, "capacity-real");
  const capacityReplacementRow = (
    await capacityRows(capacityReplacementRun.id)
  )[0]!;
  assert.equal(capacityReplacementRow.state, "released");
  assert(existsSync(join(capacityCrashWorktree, "capacity-crash-dirty.txt")));

  await wait(async () => {
    const current = await client.get<RunnerRow[]>("/api/runners");
    const entry = current.find((runner) => runner.id === "capacity-real");
    return (
      entry?.health?.status === "healthy" && entry.metrics.activeRuns === 0
    );
  });
  const capacitySilentRun = await create("CAPACITY-SILENT", "explore", 1, {
    projectId: "fixture-capacity-runner",
  });
  const capacitySilentWorktree = join(
    capacityRealRoot,
    "runs",
    capacitySilentRun.id,
    "worktree",
  );
  await wait(async () =>
    existsSync(join(capacitySilentWorktree, "capacity-silent.pid")),
  );
  const capacitySilentPid = Number(
    readFileSync(
      join(capacitySilentWorktree, "capacity-silent.pid"),
      "utf8",
    ).trim(),
  );
  assert(Number.isSafeInteger(capacitySilentPid) && capacitySilentPid > 1);
  await wait(async () => {
    try {
      process.kill(capacitySilentPid, 0);
      return false;
    } catch {
      return true;
    }
  });
  const capacitySilentSize = readFileSync(
    join(capacitySilentWorktree, "capacity-silent-writes.log"),
  ).length;
  await Bun.sleep(250);
  assert.equal(
    readFileSync(join(capacitySilentWorktree, "capacity-silent-writes.log"))
      .length,
    capacitySilentSize,
  );
  await wait(async () => {
    await capacityRows(capacitySilentRun.id);
    const status = (await detail(capacitySilentRun.id)).run.status;
    return status === "blocked" || status === "failed";
  });
  const capacitySilentDetail = await detail(capacitySilentRun.id);
  assert.notEqual(capacitySilentDetail.run.status, "succeeded");
  assert(existsSync(join(capacitySilentWorktree, "capacity-silent-dirty.txt")));
  await wait(
    async () =>
      (readManifest(join(capacityRealRoot, "runs", capacitySilentRun.id))
        ?.synced ?? false) === true,
  );
  const capacitySilentManifest = readManifest(
    join(capacityRealRoot, "runs", capacitySilentRun.id),
  );
  assert(capacitySilentManifest);
  assert.notEqual(capacitySilentManifest.outcome?.status, "succeeded");
  assert.notEqual(capacitySilentManifest.phase, "cleaned");
  const capacitySilentRow = (await capacityRows(capacitySilentRun.id))[0]!;
  assert(["expired", "released"].includes(capacitySilentRow.state));

  // Monotonic fencing tokens per Run: offers, leases, capacity reservations
  // and shared resource reservations carry the current epoch; stale holder
  // writes are rejected with secrets-free audit events and only the current
  // token wins concurrent races.
  await client.post("/api/projects", {
    id: "fixture-fencing",
    name: "fixture-fencing",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["fencing-profile"],
      maxConcurrentRuns: 4,
    },
  });
  await ensureHealthyRunner("fencing-a", {
    profile: "fencing-profile",
    host: "fencing-host-a",
    reconciled: true,
  });
  await ensureHealthyRunner("fencing-b", {
    profile: "fencing-profile",
    host: "fencing-host-b",
    reconciled: true,
  });
  const fencingSecret = "fencing-secret-prompt-value";
  const fencingArtifactSecret = "fencing-artifact-secret-content";
  const fencingRun = await create("fencing-run", "explore", 1, {
    projectId: "fixture-fencing",
    prompt: fencingSecret,
    sharedResources: ["project:fixture-fencing/lock:1"],
  });
  const fencingOfferA = await claimOffer("fencing-a");
  assert(fencingOfferA);
  assert.equal(fencingOfferA.run.id, fencingRun.id);
  assert.equal(fencingOfferA.run.fencingToken, 1);
  assert.equal(fencingOfferA.offer.fencingToken, 1);
  const fencingPendingCapsA = await capacityRows(fencingRun.id, "pending");
  assert.equal(fencingPendingCapsA.length, 1);
  assert.equal(fencingPendingCapsA[0]?.fencingToken, 1);
  const fencingSharedA = await reservations(
    `state=active&runId=${fencingRun.id}`,
  );
  assert.equal(fencingSharedA.length, 1);
  assert.equal(fencingSharedA[0]?.fencingToken, 1);
  await Bun.sleep(7400);
  // Keep the synthetic holder heartbeat fresh, then wait beyond the 8000ms
  // offer lease so polling observes expiry without racing the heartbeat TTL.
  await refreshRunner("fencing-a");
  await Bun.sleep(700);
  await status(fencingRun.id, "queued");
  const fencingOfferB = await claimOffer("fencing-b");
  assert(fencingOfferB);
  assert.equal(fencingOfferB.run.id, fencingRun.id);
  assert.equal(fencingOfferB.run.fencingToken, 2);
  assert.equal(fencingOfferB.offer.fencingToken, 2);
  assert(fencingOfferB.offer.fencingToken > fencingOfferA.offer.fencingToken);
  const fencingPendingCapsB = await capacityRows(fencingRun.id, "pending");
  assert.equal(fencingPendingCapsB.length, 1);
  assert.equal(fencingPendingCapsB[0]?.fencingToken, 2);
  const fencingSharedB = await reservations(
    `state=active&runId=${fencingRun.id}`,
  );
  assert.equal(fencingSharedB.length, 1);
  assert.equal(fencingSharedB[0]?.fencingToken, 2);
  const fencingConfirmB = await confirmOffer(
    "fencing-b",
    fencingOfferB.offer.id,
  );
  assert.equal(fencingConfirmB.run.status, "running");
  assert.equal(fencingConfirmB.run.fencingToken, 2);
  assert.equal(fencingConfirmB.offer.fencingToken, 2);
  assert.equal(fencingConfirmB.capacityReservation?.fencingToken, 2);

  const fencingDetail = await detail(fencingRun.id);
  assert.equal(fencingDetail.run.fencingToken, 2);
  assert(fencingDetail.holder);
  assert.equal(fencingDetail.holder.runnerId, "fencing-b");
  assert.equal(fencingDetail.holder.fencingToken, 2);
  assert.equal(fencingDetail.holder.active, true);
  assert.equal(fencingDetail.holder.offerId, fencingOfferB.offer.id);
  assert.equal(
    fencingDetail.holder.capacityReservationId,
    fencingConfirmB.capacityReservation?.id,
  );
  assert(fencingDetail.holder.leaseExpiresAt);
  assert(fencingDetail.holder.expiresAt);
  const fencingRunsApi = await client.get<RunView[]>("/api/runs");
  const fencingListed = fencingRunsApi.find((run) => run.id === fencingRun.id);
  assert.equal(fencingListed?.fencingToken, 2);
  assert.equal(fencingListed?.holder?.runnerId, "fencing-b");
  assert.equal(fencingListed?.holder?.fencingToken, 2);

  // The old holder token is stale after the new holder assumes. Every write
  // path rejects it and records a fencing.rejected event without secrets.
  const staleStatus = await rawStatus(fencingRun.id, "fencing-a", "blocked", 1);
  assert.equal(staleStatus.status, 409);
  const staleStatusBody = (await staleStatus.json()) as {
    error?: string;
    fencing?: { reason?: string; currentFencingToken?: number };
  };
  assert((staleStatusBody.error ?? "").toLowerCase().includes("fencing"));
  assert.equal(staleStatusBody.fencing?.reason, "stale-token");
  assert.equal(staleStatusBody.fencing?.currentFencingToken, 2);
  const staleArtifact = await rawArtifactWithContent({
    runId: fencingRun.id,
    runnerId: "fencing-a",
    fencingToken: 1,
    kind: "report",
    content: fencingArtifactSecret,
  });
  assert.equal(staleArtifact.status, 409);
  const staleEvent = await rawEvent(
    fencingRun.id,
    "fencing-a",
    1,
    "model.failed",
    { model: "fixture/model#low", reason: "stale" },
  );
  assert.equal(staleEvent.status, 409);
  assert.equal(
    ((await staleEvent.json()) as { error?: string }).error,
    "inactive assignment",
  );
  const stalePermit = await rawPermit(fencingRun.id, "fencing-a", 1, {
    available: models,
    attempted: [],
  });
  assert.equal(stalePermit.status, 409);
  const staleProgress = await rawProgress(
    fencingRun.id,
    "fencing-a",
    { kind: "harness-output", seq: 1 },
    1,
  );
  assert.equal(staleProgress.status, 409);

  // Missing tokens are rejected on every write path as well.
  const missingStatus = await rawStatus(
    fencingRun.id,
    "fencing-b",
    "running",
    null,
  );
  assert.equal(missingStatus.status, 400);
  const missingArtifactFence = await rawArtifactWithContent({
    runId: fencingRun.id,
    runnerId: "fencing-b",
    fencingToken: null,
    kind: "report",
    content: "missing-token-secret",
  });
  assert.equal(missingArtifactFence.status, 400);
  const missingEvent = await rawEvent(
    fencingRun.id,
    "fencing-b",
    null,
    "model.failed",
  );
  assert.equal(missingEvent.status, 400);
  const missingPermit = await rawPermit(fencingRun.id, "fencing-b", null, {
    available: models,
    attempted: [],
  });
  assert.equal(missingPermit.status, 400);
  const missingProgress = await rawProgress(
    fencingRun.id,
    "fencing-b",
    { kind: "harness-output", seq: 1 },
    null,
  );
  assert.equal(missingProgress.status, 400);

  await verifyFencingReviewFixes({
    url,
    fencingRunId: fencingRun.id,
    fencingToken: 2,
    models,
    rawStatus,
    rawArtifactWithContent,
    rawEvent,
    rawPermit,
    rawProgress,
    cli,
  });

  const fencingAfterRejections = await detail(fencingRun.id);
  assert.equal(fencingAfterRejections.run.status, "running");
  assert.equal(
    fencingAfterRejections.artifacts.filter(
      (artifact) => artifact.kind !== "run-context",
    ).length,
    0,
  );
  const fencingRejections = fencingAfterRejections.events.filter(
    (event) => event.type === "fencing.rejected",
  );
  // Event writes from another Runner are refused by the active assignment
  // guard before fencing evaluation, so they record no fencing.rejected event.
  for (const operation of ["status", "artifact", "permit", "progress"]) {
    const stale = fencingRejections.find(
      (event) =>
        event.data.operation === operation &&
        event.data.reason === "stale-token",
    );
    assert(stale, `missing stale-token rejection for ${operation}`);
    assert.equal(stale.data.presentedToken, 1);
    assert.equal(stale.data.currentFencingToken, 2);
    assert.equal(stale.data.currentRunnerId, "fencing-b");
    assert.equal(stale.data.runnerId, "fencing-a");
    const mismatch = fencingRejections.find(
      (event) =>
        event.data.operation === operation &&
        event.data.reason === "holder-mismatch",
    );
    assert(mismatch, `missing holder-mismatch rejection for ${operation}`);
    assert.equal(mismatch.data.presentedToken, 2);
    assert.equal(mismatch.data.currentFencingToken, 2);
    assert.equal(mismatch.data.currentRunnerId, "fencing-b");
    assert.equal(mismatch.data.runnerId, "fencing-a");
  }
  assert(
    !fencingRejections.some(
      (event) =>
        event.data.operation === "event" &&
        (event.data.reason === "stale-token" ||
          event.data.reason === "holder-mismatch"),
    ),
  );
  for (const operation of [
    "status",
    "artifact",
    "event",
    "permit",
    "progress",
  ]) {
    const missing = fencingRejections.find(
      (event) =>
        event.data.operation === operation &&
        event.data.reason === "missing-token",
    );
    assert(missing, `missing missing-token rejection for ${operation}`);
    assert.equal(missing.data.currentFencingToken, 2);
  }
  assert(
    !JSON.stringify(fencingAfterRejections.events).includes(fencingSecret),
  );
  assert(
    !JSON.stringify(fencingAfterRejections.events).includes(
      fencingArtifactSecret,
    ),
  );
  const fencingAuditEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?type=fencing.rejected&limit=100");
  assert(
    fencingAuditEvents.some(
      (event) =>
        event.data.runId === fencingRun.id &&
        event.data.operation === "status" &&
        event.data.reason === "stale-token",
    ),
  );
  assert(!JSON.stringify(fencingAuditEvents).includes(fencingSecret));

  // Current holder writes succeed with the current token.
  const currentArtifact = await rawArtifact(
    fencingRun.id,
    "fencing-b",
    "report",
    2,
  );
  assert.equal(currentArtifact.status, 201);
  const currentProgress = await rawProgress(
    fencingRun.id,
    "fencing-b",
    { kind: "harness-output", seq: 1 },
    2,
  );
  assert.equal(currentProgress.status, 200);
  const currentEvent = await rawEvent(
    fencingRun.id,
    "fencing-b",
    2,
    "run.reconciled",
    { marker: "ok" },
  );
  assert.equal(currentEvent.status, 201);
  const currentPermit = await rawPermit(fencingRun.id, "fencing-b", 2, {
    available: models,
    attempted: [],
  });
  assert.equal(currentPermit.status, 200);
  assert.equal((await detail(fencingRun.id)).run.status, "running");

  // API and CLI expose the holder state and fencing tokens.
  const fencingCliShow = cli("run", "show", fencingRun.id);
  assert(fencingCliShow.includes("Detentor"));
  assert(fencingCliShow.includes("fencing-b"));
  assert(fencingCliShow.includes("token=2"));
  const fencingCliShowJson = JSON.parse(
    cli("run", "show", fencingRun.id, "--json"),
  ) as {
    run: RunView;
    holder?: RunHolderView;
  };
  assert.equal(fencingCliShowJson.run.fencingToken, 2);
  assert.equal(fencingCliShowJson.holder?.runnerId, "fencing-b");
  assert.equal(fencingCliShowJson.holder?.fencingToken, 2);
  assert.equal(fencingCliShowJson.holder?.active, true);
  const fencingOffersCli = JSON.parse(
    cli("offers", "--run", fencingRun.id, "--json"),
  ) as RunnerOffer[];
  assert(fencingOffersCli.some((offer) => offer.fencingToken === 1));
  assert(fencingOffersCli.some((offer) => offer.fencingToken === 2));
  const fencingCapsCli = JSON.parse(
    cli("capacity-reservations", "--run", fencingRun.id, "--json"),
  ) as CapacityRow[];
  assert(fencingCapsCli.some((reservation) => reservation.fencingToken === 2));
  const fencingOffersText = cli("offers", "--run", fencingRun.id);
  assert(fencingOffersText.includes("token=1"));
  assert(fencingOffersText.includes("token=2"));
  const fencingCapsText = cli("capacity-reservations", "--run", fencingRun.id);
  assert(fencingCapsText.includes("token=2"));
  await setStatus(fencingRun.id, "fencing-b", "cancelled");
  await status(fencingRun.id, "cancelled");
}
