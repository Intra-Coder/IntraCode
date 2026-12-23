import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  claim,
  claimOffer,
  client,
  confirmOffer,
  create,
  db,
  detail,
  heartbeatSnapshot,
  markerInvocations,
  models,
  pilotPgArgs,
  pilotPort,
  processes,
  psqlValue,
  rawArtifact,
  rawProgress,
  rawStatus,
  registerRunner,
  reservations,
  type ReservationView,
  root,
  runnerHost,
  runtime,
  type RunView,
  setStatus,
  start,
  status,
  stopFixtureRunner,
  url,
  wait,
} from "./pilot-harness";
import type { ReservationExpiryFacts } from "./pilot-reservation-expiry";
import type { SharedResourcesFacts } from "./pilot-shared-resources";

export async function verifyReservationAuthority(
  input: Pick<SharedResourcesFacts, "contender"> &
    Pick<ReservationExpiryFacts, "guardReservationKey">,
) {
  const { contender, guardReservationKey } = input;
  // Terminal release is idempotent and emits no duplicate events.
  const releaseKey = "project:fixture/release:1";
  const releaseRun = await create("release-run", "explore", 1, {
    sharedResources: [releaseKey],
  });
  const releaseClaim = await claim("release-runner");
  assert.equal(releaseClaim?.id, releaseRun.id);
  const [cancelA, cancelB, concurrentReconcile] = await Promise.all([
    rawStatus(releaseRun.id, "release-runner", "cancelled"),
    rawStatus(releaseRun.id, "release-runner", "cancelled"),
    fetch(`${url}/api/reservations?state=all`),
  ]);
  assert.deepEqual([cancelA.status, cancelB.status].sort(), [200, 404]);
  assert.equal(concurrentReconcile.status, 200);
  const releaseDetail = await detail(releaseRun.id);
  assert.equal(releaseDetail.run.status, "cancelled");
  assert.equal(
    releaseDetail.events.filter((event) => event.type === "run.cancelled")
      .length,
    1,
  );
  const releaseEvents = releaseDetail.events.filter(
    (event) => event.type === "resource.released",
  );
  assert.equal(releaseEvents.length, 1);
  assert.equal(releaseEvents[0]!.data.key, releaseKey);
  assert.equal(releaseEvents[0]!.data.runId, releaseRun.id);
  assert.equal(releaseEvents[0]!.data.runnerId, "release-runner");
  assert.equal(releaseEvents[0]!.data.reason, "run-cancelled");
  const releasedRow = (await reservations("state=all")).find(
    (reservation) => reservation.runId === releaseRun.id,
  );
  assert.equal(releasedRow?.state, "released");
  assert(
    (await rawStatus(releaseRun.id, "release-runner", "cancelled")).status ===
      404,
  );
  assert.equal(
    (await detail(releaseRun.id)).events.filter(
      (event) => event.type === "resource.released",
    ).length,
    1,
  );

  // Runs without shared resources keep the existing behavior.
  const plainRun = await create("plain-no-resources");
  const plainClaim = await claim("plain-runner");
  assert.equal(plainClaim?.id, plainRun.id);
  await setStatus(plainRun.id, "plain-runner", "cancelled");
  await status(plainRun.id, "cancelled");
  assert(
    !(await detail(plainRun.id)).events.some((event) =>
      event.type.startsWith("resource."),
    ),
  );
  assert.equal(
    (await reservations(`state=all&runId=${plainRun.id}`)).length,
    0,
  );

  // Retry copies shared resource declarations into the new Run.
  const retryKey = "project:fixture/retry:1";
  const retryOriginal = await create("retry-resource", "explore", 1, {
    sharedResources: [retryKey],
  });
  const retryOriginalClaim = await claim("retry-original-runner");
  assert.equal(retryOriginalClaim?.id, retryOriginal.id);
  await setStatus(retryOriginal.id, "retry-original-runner", "blocked");
  await status(retryOriginal.id, "blocked");
  const retryCopy = await client.post<RunView>(
    `/api/runs/${retryOriginal.id}/requeue`,
    {},
  );
  assert.notEqual(retryCopy.id, retryOriginal.id);
  assert.deepEqual(retryCopy.requirements.sharedResources, [retryKey]);
  const retryCopyClaim = await claim("retry-copy-runner");
  assert.equal(retryCopyClaim?.id, retryCopy.id);
  assert(
    (await detail(retryCopy.id)).events.some(
      (event) =>
        event.type === "resource.acquired" && event.data.key === retryKey,
    ),
  );
  await setStatus(retryCopy.id, "retry-copy-runner", "cancelled");
  await status(retryCopy.id, "cancelled");

  // Invalid reservation filters and forged resource events are rejected.
  const invalidFilter = await fetch(`${url}/api/reservations?state=bogus`);
  assert.equal(invalidFilter.status, 400);
  const forgedEvent = await fetch(`${url}/api/runs/${plainRun.id}/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "resource.acquired",
      data: { key: "forged" },
    }),
  });
  assert.equal(forgedEvent.status, 400);

  // Invalid TTL policy is rejected without storing the project.
  const invalidPolicy = await fetch(`${url}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "invalid-ttl",
      name: "invalid-ttl",
      repoPath: join(root, "repo"),
      gitRemote: "local",
      policy: {
        autonomy: 0,
        allowedModels: models.map((x) => x + "#low"),
        sharedResourceTtlMs: -1,
      },
    }),
  });
  assert.equal(invalidPolicy.status, 400);
  assert((await invalidPolicy.text()).includes("sharedResourceTtlMs"));

  // Project policy TTL and per-scope override are observable on acquisition.
  const scopeProjectKey = "project:fixture-ttl/scope:1";
  const scopeHostKey = `host:${runnerHost}/port:6543`;
  await registerRunner("scope-runner", runnerHost);
  const scopeRun = await create("ttl-scope", "explore", 1, {
    sharedResources: [scopeProjectKey, scopeHostKey],
    projectId: "fixture-ttl",
  });
  const scopeClaim = await claim("scope-runner");
  assert.equal(scopeClaim?.id, scopeRun.id);
  const scopeRows = await reservations(`state=active&runId=${scopeRun.id}`);
  const projectScopeRow = scopeRows.find(
    (row) => row.resourceKey === scopeProjectKey,
  );
  const hostScopeRow = scopeRows.find(
    (row) => row.resourceKey === scopeHostKey,
  );
  assert(projectScopeRow && hostScopeRow);
  const projectTtl =
    Date.parse(projectScopeRow.expiresAt) -
    Date.parse(projectScopeRow.acquiredAt);
  const hostTtl =
    Date.parse(hostScopeRow.expiresAt) - Date.parse(hostScopeRow.acquiredAt);
  assert(projectTtl >= 3800 && projectTtl <= 4500);
  assert(hostTtl >= 7800 && hostTtl <= 8800);
  assert(hostTtl > projectTtl + 500);
  assert.equal(projectScopeRow.version, 1);
  assert.equal(hostScopeRow.version, 1);
  await setStatus(scopeRun.id, "scope-runner", "cancelled");
  await status(scopeRun.id, "cancelled");

  // Expired reservation loses authority over status, artifacts, permit and progress.
  const guardSecret = "guard-secret-prompt-value";
  const guarded = await create("guard-expiry", "explore", 1, {
    sharedResources: [guardReservationKey],
    projectId: "fixture-ttl",
    prompt: guardSecret,
  });
  const guardClaim = await claim("guard-runner");
  assert.equal(guardClaim?.id, guarded.id);
  const runningBeforeExpiry = await rawStatus(
    guarded.id,
    "guard-runner",
    "running",
  );
  assert.equal(runningBeforeExpiry.status, 200);
  const guardActive = (
    await reservations(`state=active&runId=${guarded.id}`)
  ).find((row) => row.resourceKey === guardReservationKey);
  assert(guardActive);
  assert.equal(guardActive.state, "active");
  assert.equal(guardActive.version, 1);
  // Bare heartbeat of an active process must not renew the reservation.
  await client.post("/api/runners/heartbeat", {
    ...heartbeatSnapshot("guard-runner", "fixture-host"),
    activeRuns: 1,
  });
  const guardAfterBareHeartbeat = (
    await reservations(`state=active&runId=${guarded.id}`)
  ).find((row) => row.resourceKey === guardReservationKey);
  assert.equal(guardAfterBareHeartbeat?.version, 1);
  assert.equal(guardAfterBareHeartbeat?.expiresAt, guardActive.expiresAt);
  await wait(async () => {
    await reservations(`state=all&runId=${guarded.id}`);
    return (await detail(guarded.id)).run.status === "blocked";
  });
  const guardDetail = await detail(guarded.id);
  assert.equal(guardDetail.run.result?.reason, "reservation-expired");
  assert(guardDetail.run.error?.includes(guardReservationKey));
  const rejectedRunning = await rawStatus(
    guarded.id,
    "guard-runner",
    "running",
  );
  assert.equal(rejectedRunning.status, 409);
  assert((await rejectedRunning.text()).includes("reconciled"));
  const rejectedSucceeded = await rawStatus(
    guarded.id,
    "guard-runner",
    "succeeded",
  );
  assert.equal(rejectedSucceeded.status, 409);
  const rejectedArtifact = await rawArtifact(
    guarded.id,
    "guard-runner",
    "report",
  );
  assert.equal(rejectedArtifact.status, 409);
  assert.equal(
    (await detail(guarded.id)).artifacts.filter(
      (artifact) => artifact.kind !== "run-context",
    ).length,
    0,
  );
  assert(
    (await fetch(`${url}/api/runs/${guarded.id}/artifacts/report`)).status ===
      404,
  );
  const rejectedPermit = await fetch(`${url}/api/runs/${guarded.id}/permit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      runnerId: "guard-runner",
      fencingToken: guardClaim.fencingToken,
      available: models,
      attempted: [],
    }),
  });
  assert.equal(rejectedPermit.status, 409);
  assert((await rejectedPermit.text()).includes("reconciled"));
  const rejectedProgress = await rawProgress(guarded.id, "guard-runner", {
    kind: "harness-output",
    seq: 1,
  });
  assert.equal(rejectedProgress.status, 409);
  const guardExpired = (
    await reservations(`state=all&runId=${guarded.id}`)
  ).find((row) => row.resourceKey === guardReservationKey);
  assert.equal(guardExpired?.state, "expired");
  assert.equal(guardExpired?.version, 1);
  assert.equal(guardExpired?.expiresAt, guardActive.expiresAt);
  const guardEvents = (await detail(guarded.id)).events;
  assert.equal(
    guardEvents.filter((event) => event.type === "resource.acquired").length,
    1,
  );
  assert.equal(
    guardEvents.filter((event) => event.type === "resource.expired").length,
    1,
  );
  assert.equal(
    guardEvents.filter((event) => event.type === "resource.reconciled").length,
    1,
  );
  assert.equal(
    guardEvents.filter((event) => event.type === "resource.renewed").length,
    0,
  );
  assert.equal(
    guardEvents.filter((event) => event.type === "resource.released").length,
    0,
  );
  assert(!JSON.stringify(guardEvents).includes(guardSecret));

  // Confirmed progress sources renew with fresh monotonic sequences; replay is rejected.
  const progressSourceKey = "project:fixture/progress-source:1";
  const progressSourceRun = await create("progress-sources", "explore", 1, {
    sharedResources: [progressSourceKey],
  });
  const progressSourceClaim = await claim("progress-source-runner");
  assert.equal(progressSourceClaim?.id, progressSourceRun.id);
  assert.equal(progressSourceClaim?.progressSeq, 0);
  const progressSourceToken = progressSourceClaim.fencingToken;
  assert.equal(
    (await rawStatus(progressSourceRun.id, "progress-source-runner", "running"))
      .status,
    200,
  );
  const progressSourceRow = async () =>
    (await reservations(`state=active&runId=${progressSourceRun.id}`)).find(
      (row) => row.resourceKey === progressSourceKey,
    );
  const sourceInitial = await progressSourceRow();
  assert(sourceInitial);
  assert.equal(sourceInitial.version, 1);
  await client.post("/api/runners/heartbeat", {
    ...heartbeatSnapshot("progress-source-runner", "fixture-host"),
    activeRuns: 1,
  });
  const sourceAfterBare = await progressSourceRow();
  assert.equal(sourceAfterBare?.version, 1);
  assert.equal(sourceAfterBare?.expiresAt, sourceInitial.expiresAt);
  const heartbeatWithProgress = await client.post<{
    ok: boolean;
    progress?: {
      status: string;
      version: number | null;
      expiresAt: string | null;
    };
  }>("/api/runners/heartbeat", {
    ...heartbeatSnapshot("progress-source-runner", "fixture-host"),
    activeRuns: 1,
    progress: {
      runId: progressSourceRun.id,
      kind: "harness-step",
      seq: 1,
      fencingToken: progressSourceToken,
    },
  });
  assert.equal(heartbeatWithProgress.ok, true);
  assert.equal(heartbeatWithProgress.progress?.status, "renewed");
  assert.equal(heartbeatWithProgress.progress?.version, 2);
  const sourceAfterHeartbeat = await progressSourceRow();
  assert.equal(sourceAfterHeartbeat?.version, 2);
  assert(
    Date.parse(sourceAfterHeartbeat!.expiresAt) >
      Date.parse(sourceInitial.expiresAt),
  );
  const replayHeartbeat = await fetch(`${url}/api/runners/heartbeat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...heartbeatSnapshot("progress-source-runner", "fixture-host"),
      progress: {
        runId: progressSourceRun.id,
        kind: "harness-step",
        seq: 1,
        fencingToken: progressSourceToken,
      },
    }),
  });
  assert.equal(replayHeartbeat.status, 409);
  assert.equal((await progressSourceRow())?.version, 2);
  const runEventProgress = await rawProgress(
    progressSourceRun.id,
    "progress-source-runner",
    { kind: "run-event", seq: 2 },
  );
  assert.equal(runEventProgress.status, 200);
  const sourceAfterRunEvent = await progressSourceRow();
  assert.equal(sourceAfterRunEvent?.version, 3);
  const executionEventResponse = await fetch(
    `${url}/api/runs/${progressSourceRun.id}/events`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "model.failed",
        runnerId: "progress-source-runner",
        fencingToken: progressSourceToken,
        data: { model: "fixture/model#low", reason: "timeout" },
      }),
    },
  );
  assert.equal(executionEventResponse.status, 201);
  const executionEventBody = (await executionEventResponse.json()) as {
    progressSeq?: number | null;
  };
  assert.equal(executionEventBody.progressSeq, 3);
  const sourceAfterEvent = await progressSourceRow();
  assert.equal(sourceAfterEvent?.version, 4);
  assert(
    Date.parse(sourceAfterEvent!.expiresAt) >
      Date.parse(sourceInitial.expiresAt),
  );
  const staleAfterEvent = await rawProgress(
    progressSourceRun.id,
    "progress-source-runner",
    { kind: "harness-output", seq: 3 },
  );
  assert.equal(staleAfterEvent.status, 409);
  assert.equal((await progressSourceRow())?.version, 4);
  await client.post("/api/runners/heartbeat", {
    ...heartbeatSnapshot("progress-source-runner", "fixture-host"),
    activeRuns: 1,
  });
  assert.equal((await progressSourceRow())?.version, 4);
  const progressSourceEvents = (await detail(progressSourceRun.id)).events;
  const progressSourceRenewed = progressSourceEvents.filter(
    (event) => event.type === "resource.renewed",
  );
  assert(
    progressSourceRenewed.some((event) => event.data.reason === "harness-step"),
  );
  assert(
    progressSourceRenewed.filter((event) => event.data.reason === "run-event")
      .length >= 2,
  );
  await setStatus(progressSourceRun.id, "progress-source-runner", "cancelled");
  await status(progressSourceRun.id, "cancelled");

  // Another Run acquires the expired key and can complete successfully.
  const takenOver = await create("takeover-expired", "explore", 1, {
    sharedResources: [guardReservationKey],
    projectId: "fixture-ttl",
  });
  const takeoverClaim = await claim("guard-runner-2");
  assert.equal(takeoverClaim?.id, takenOver.id);
  assert.equal(
    (await rawStatus(takenOver.id, "guard-runner-2", "running")).status,
    200,
  );
  assert.equal(
    (await rawArtifact(takenOver.id, "guard-runner-2", "report")).status,
    201,
  );
  assert.equal(
    (await rawArtifact(takenOver.id, "guard-runner-2", "run-summary")).status,
    201,
  );
  assert.equal(
    (await rawStatus(takenOver.id, "guard-runner-2", "succeeded")).status,
    200,
  );
  await status(takenOver.id, "succeeded");
  const takeoverReservation = (
    await reservations(`state=all&runId=${takenOver.id}`)
  ).find((row) => row.resourceKey === guardReservationKey);
  assert.equal(takeoverReservation?.state, "released");
  assert.equal(takeoverReservation?.version, 1);
  assert(
    (await detail(takenOver.id)).events.some(
      (event) =>
        event.type === "resource.acquired" &&
        event.data.key === guardReservationKey,
    ),
  );
  assert.equal((await detail(guarded.id)).run.status, "blocked");

  // Re-claiming a pending Run validates existing reservations without re-acquiring.
  const resumeKey = "project:fixture-ttl/resume:1";
  const resumeRun = await create("resume-expired", "explore", 1, {
    sharedResources: [resumeKey],
    projectId: "fixture-ttl",
  });
  const resumeFirst = await claim("resume-runner");
  assert.equal(resumeFirst?.id, resumeRun.id);
  await Bun.sleep(4600);
  const resumeSecond = await claim("resume-runner");
  assert.equal(resumeSecond, null);
  await status(resumeRun.id, "blocked");
  const resumeRows = await reservations(`state=all&runId=${resumeRun.id}`);
  assert.equal(resumeRows.length, 1);
  assert.equal(resumeRows[0]!.state, "expired");
  const resumeDetail = await detail(resumeRun.id);
  assert(!resumeDetail.run.error?.includes("held by run"));
  assert(resumeDetail.run.error?.includes(resumeKey));
  assert.equal(resumeDetail.run.result?.reason, "reservation-expired");
  const resumeEvents = resumeDetail.events;
  assert.equal(
    resumeEvents.filter((event) => event.type === "resource.acquired").length,
    1,
  );
  assert.equal(
    resumeEvents.filter((event) => event.type === "resource.renewed").length,
    0,
  );
  assert.equal(
    resumeEvents.filter((event) => event.type === "resource.conflict").length,
    0,
  );
  assert.equal(
    resumeEvents.filter((event) => event.type === "resource.reconciled").length,
    1,
  );

  // A valid pending Offer is returned again without new acquisition events.
  const pendingKey = "project:fixture/pending:1";
  const pendingRun = await create("pending-valid", "explore", 1, {
    sharedResources: [pendingKey],
  });
  const pendingFirst = await claimOffer("pending-runner");
  assert(pendingFirst);
  assert.equal(pendingFirst.run.id, pendingRun.id);
  assert.equal(pendingFirst.offer.state, "offered");
  const pendingSecond = await claimOffer("pending-runner");
  assert(pendingSecond);
  assert.equal(pendingSecond.offer.id, pendingFirst.offer.id);
  assert.equal(pendingSecond.run.id, pendingRun.id);
  const pendingConfirmed = await confirmOffer(
    "pending-runner",
    pendingFirst.offer.id,
  );
  assert.equal(pendingConfirmed.run.status, "running");
  assert.equal(pendingConfirmed.offer.state, "confirmed");
  const pendingRows = await reservations(`state=active&runId=${pendingRun.id}`);
  assert.equal(pendingRows.length, 1);
  assert.equal(pendingRows[0]!.version, 1);
  const pendingEvents = (await detail(pendingRun.id)).events;
  assert.equal(
    pendingEvents.filter((event) => event.type === "resource.acquired").length,
    1,
  );
  assert.equal(
    pendingEvents.filter((event) => event.type === "offer.created").length,
    1,
  );
  assert.equal(
    pendingEvents.filter((event) => event.type === "offer.confirmed").length,
    1,
  );
  await setStatus(pendingRun.id, "pending-runner", "cancelled");
  await status(pendingRun.id, "cancelled");

  // Real Runner conflict path: queued contender is blocked at claim without
  // runtime, worktree or process invocation.
  const realConflictKey = "project:fixture/real-conflict:1";
  const realConflictHolder = await create(
    "real-conflict-holder",
    "explore",
    1,
    {
      sharedResources: [realConflictKey],
    },
  );
  const realConflictHolderClaim = await claim("remote-holder");
  assert.equal(realConflictHolderClaim?.id, realConflictHolder.id);
  const realConflictContender = await create(
    "real-conflict-contender",
    "explore",
    1,
    { sharedResources: [realConflictKey] },
  );
  const realConflictMarkerBefore = markerInvocations();
  processes.runner = start("runner");
  await status(realConflictContender.id, "blocked");
  const realConflictDetail = await detail(realConflictContender.id);
  assert(realConflictDetail.run.error?.includes(realConflictKey));
  assert(realConflictDetail.run.error?.includes(realConflictHolder.id));
  assert(!existsSync(runtime(realConflictContender.id)));
  assert.equal(markerInvocations(), realConflictMarkerBefore);
  assert(
    (await reservations(`state=all&runId=${realConflictHolder.id}`)).some(
      (row) => row.state === "active",
    ),
  );
  await stopFixtureRunner();
  await setStatus(realConflictHolder.id, "remote-holder", "cancelled");
  await status(realConflictHolder.id, "cancelled");

  // Two-phase permit: confirmation returns reservations without model attempt;
  // expired reservations never reach the Runner or spawn a process.
  const confirmKey = "project:fixture-ttl/c2-confirm:1";
  const confirmRun = await create("c2-confirm", "explore", 1, {
    sharedResources: [confirmKey],
    projectId: "fixture-ttl",
  });
  const confirmClaim = await claim("c2-confirm-runner");
  assert.equal(confirmClaim?.id, confirmRun.id);
  const confirmToken = confirmClaim.fencingToken;
  const confirmMarkerBefore = markerInvocations();
  const confirmResponse = await fetch(
    `${url}/api/runs/${confirmRun.id}/permit`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId: "c2-confirm-runner",
        fencingToken: confirmToken,
        confirm: true,
      }),
    },
  );
  assert.equal(confirmResponse.status, 200);
  const confirmBody = (await confirmResponse.json()) as {
    project?: unknown;
    candidate?: unknown;
    reservations?: ReservationView[];
    progressSeq?: number;
  };
  assert(confirmBody.project);
  assert.equal(confirmBody.candidate, undefined);
  assert.equal(confirmBody.progressSeq, 0);
  assert.equal(confirmBody.reservations?.length, 1);
  assert.equal(confirmBody.reservations?.[0]?.resourceKey, confirmKey);
  assert.equal(markerInvocations(), confirmMarkerBefore);
  assert.equal(
    (await detail(confirmRun.id)).events.filter(
      (event) => event.type === "model.attempt",
    ).length,
    0,
  );
  await Bun.sleep(4600);
  const expiredConfirm = await fetch(
    `${url}/api/runs/${confirmRun.id}/permit`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId: "c2-confirm-runner",
        fencingToken: confirmToken,
        confirm: true,
      }),
    },
  );
  assert.equal(expiredConfirm.status, 409);
  await status(confirmRun.id, "blocked");
  assert(!existsSync(runtime(confirmRun.id)));
  assert.equal(markerInvocations(), confirmMarkerBefore);

  const expiredPendingKey = "project:fixture-ttl/c2-expired:1";
  const expiredPendingRun = await create("c2-expired", "explore", 1, {
    sharedResources: [expiredPendingKey],
    projectId: "fixture-ttl",
  });
  const expiredPendingClaim = await claim("fixture");
  assert.equal(expiredPendingClaim?.id, expiredPendingRun.id);
  await Bun.sleep(4600);
  const expiredPendingMarkerBefore = markerInvocations();
  processes.runner = start("runner");
  await status(expiredPendingRun.id, "blocked");
  assert(!existsSync(runtime(expiredPendingRun.id)));
  assert.equal(markerInvocations(), expiredPendingMarkerBefore);
  const expiredPendingDetail = await detail(expiredPendingRun.id);
  assert(expiredPendingDetail.run.error?.includes(expiredPendingKey));
  assert.equal(expiredPendingDetail.run.result?.reason, "reservation-expired");
  assert.equal(
    expiredPendingDetail.events.filter(
      (event) => event.type === "resource.renewed",
    ).length,
    0,
  );
  await stopFixtureRunner();

  // A Run with declared shared resources and zero reservation rows is reconciled
  // blocked even without periodic ticks.
  const zeroRowsKey = "project:fixture/zero-rows:1";
  const zeroRowsRun = await create("zero-rows", "explore", 1, {
    sharedResources: [zeroRowsKey],
  });
  const zeroRowsClaim = await claim("zero-rows-runner");
  assert.equal(zeroRowsClaim?.id, zeroRowsRun.id);
  execFileSync("psql", [
    ...pilotPgArgs,
    db,
    "-c",
    `DELETE FROM shared_resource_reservations WHERE run_id = '${zeroRowsRun.id}'`,
  ]);
  await wait(async () => {
    await reservations(`state=all&runId=${zeroRowsRun.id}`);
    return (await detail(zeroRowsRun.id)).run.status === "blocked";
  });
  const zeroRowsDetail = await detail(zeroRowsRun.id);
  assert(zeroRowsDetail.run.error?.includes(zeroRowsKey));
  assert(zeroRowsDetail.run.error?.includes("reconcil"));
  assert.equal(zeroRowsDetail.run.result?.reason, "reservation-missing");
  assert(
    zeroRowsDetail.events.some(
      (event) =>
        event.type === "resource.reconciled" &&
        event.data.action === "blocked" &&
        event.data.reason === "reservation-missing",
    ),
  );
  assert(zeroRowsDetail.events.some((event) => event.type === "run.blocked"));
  assert(!existsSync(runtime(zeroRowsRun.id)));

  // Immediate takeover after TTL expiry before any periodic reconciliation:
  // acquisition reconciles the old owner and releases its other active keys.
  const raceTakeoverKey = "project:fixture-ttl/race-takeover:1";
  const raceOtherHostKey = `host:${runnerHost}/race-other:1`;
  await registerRunner("takeover-a-runner", runnerHost);
  const raceTakeoverOld = await create("race-takeover-old", "explore", 1, {
    sharedResources: [raceTakeoverKey, raceOtherHostKey],
    projectId: "fixture-ttl",
  });
  const raceTakeoverOldClaim = await claim("takeover-a-runner");
  assert.equal(raceTakeoverOldClaim?.id, raceTakeoverOld.id);
  assert.equal((await detail(raceTakeoverOld.id)).run.status, "running");
  await Bun.sleep(4600);
  // No periodic reconciliation has run yet; check persisted state directly so
  // the contender claim, not the detail endpoint, triggers the takeover.
  assert.equal(
    psqlValue(`SELECT status FROM runs WHERE id = '${raceTakeoverOld.id}'`),
    "running",
  );
  const raceTakeoverNew = await create("race-takeover-new", "explore", 1, {
    sharedResources: [raceTakeoverKey],
    projectId: "fixture-ttl",
  });
  const raceTakeoverNewClaim = await claim("takeover-b-runner");
  assert.equal(raceTakeoverNewClaim?.id, raceTakeoverNew.id);
  const raceTakeoverOldAfter = await detail(raceTakeoverOld.id);
  assert.equal(raceTakeoverOldAfter.run.status, "blocked");
  assert.equal(raceTakeoverOldAfter.run.result?.reason, "reservation-expired");
  assert(raceTakeoverOldAfter.run.error?.includes(raceTakeoverKey));
  assert.equal(
    raceTakeoverOldAfter.events.filter((event) => event.type === "run.blocked")
      .length,
    1,
  );
  assert.equal(
    raceTakeoverOldAfter.events.filter(
      (event) => event.type === "resource.reconciled",
    ).length,
    1,
  );
  assert.equal(
    raceTakeoverOldAfter.events.filter(
      (event) =>
        event.type === "resource.released" &&
        event.data.reason === "reconciled",
    ).length,
    1,
  );
  const raceTakeoverOldRows = await reservations(
    `state=all&runId=${raceTakeoverOld.id}`,
  );
  assert(
    raceTakeoverOldRows.some(
      (row) => row.resourceKey === raceTakeoverKey && row.state === "expired",
    ),
  );
  assert(
    raceTakeoverOldRows.some(
      (row) => row.resourceKey === raceOtherHostKey && row.state === "released",
    ),
  );
  assert.equal(
    (await rawStatus(raceTakeoverNew.id, "takeover-b-runner", "running"))
      .status,
    200,
  );
  assert.equal(
    (await rawArtifact(raceTakeoverNew.id, "takeover-b-runner", "report"))
      .status,
    201,
  );
  assert.equal(
    (await rawArtifact(raceTakeoverNew.id, "takeover-b-runner", "run-summary"))
      .status,
    201,
  );
  assert.equal(
    (await rawStatus(raceTakeoverNew.id, "takeover-b-runner", "succeeded"))
      .status,
    200,
  );
  await status(raceTakeoverNew.id, "succeeded");

  // Concurrent renewal and acquisition/takeover at expiry stay consistent.
  const renewRaceKey = "project:fixture-ttl/renew-race:1";
  const renewRaceA = await create("renew-race-a", "explore", 1, {
    sharedResources: [renewRaceKey],
    projectId: "fixture-ttl",
  });
  const renewRaceAClaim = await claim("renew-race-a");
  assert.equal(renewRaceAClaim?.id, renewRaceA.id);
  await Bun.sleep(4600);
  const renewRaceB = await create("renew-race-b", "explore", 1, {
    sharedResources: [renewRaceKey],
    projectId: "fixture-ttl",
  });
  const [renewRaceProgress, renewRaceClaim] = await Promise.all([
    rawProgress(renewRaceA.id, "renew-race-a", {
      kind: "harness-step",
      seq: 1,
    }),
    claim("renew-race-b"),
  ]);
  assert.equal(renewRaceProgress.status, 409);
  assert.equal(renewRaceClaim?.id, renewRaceB.id);
  const renewRaceADetail = await detail(renewRaceA.id);
  assert.equal(renewRaceADetail.run.status, "blocked");
  assert.equal(renewRaceADetail.run.result?.reason, "reservation-expired");
  assert.equal(
    renewRaceADetail.events.filter((event) => event.type === "run.blocked")
      .length,
    1,
  );
  assert.equal(
    renewRaceADetail.events.filter(
      (event) => event.type === "resource.reconciled",
    ).length,
    1,
  );
  assert.equal(
    renewRaceADetail.events.filter((event) => event.type === "resource.expired")
      .length,
    1,
  );
  const renewRaceActive = (await reservations("state=active")).filter(
    (row) => row.resourceKey === renewRaceKey,
  );
  assert.equal(renewRaceActive.length, 1);
  assert.equal(renewRaceActive[0]!.runId, renewRaceB.id);
  const renewRaceOldRow = (
    await reservations(`state=all&runId=${renewRaceA.id}`)
  ).find((row) => row.resourceKey === renewRaceKey);
  assert.equal(renewRaceOldRow?.state, "expired");
  assert.equal(renewRaceOldRow?.version, 1);
  await setStatus(renewRaceB.id, "renew-race-b", "cancelled");
  await status(renewRaceB.id, "cancelled");

  // Periodic Orchestrator reconciliation also closes expired owners.
  const periodicKey = "project:fixture-ttl/periodic:1";
  const periodicRun = await create("periodic-expiry", "explore", 1, {
    sharedResources: [periodicKey],
    projectId: "fixture-ttl",
  });
  const periodicClaim = await claim("periodic-runner");
  assert.equal(periodicClaim?.id, periodicRun.id);
  const periodicPort = pilotPort + 2;
  const periodicUrl = `http://127.0.0.1:${periodicPort}`;
  const periodicApi = start("orchestrator", {
    PORT: String(periodicPort),
    FACTORY_RECONCILE_MS: "100",
  });
  try {
    await wait(() =>
      fetch(`${periodicUrl}/health`).then(
        (response) => response.ok,
        () => false,
      ),
    );
    await status(periodicRun.id, "blocked");
  } finally {
    periodicApi.kill();
    await wait(
      async () =>
        periodicApi.exitCode !== null || periodicApi.signalCode !== null,
    );
  }
  assert((await detail(periodicRun.id)).run.error?.includes(periodicKey));

  // Status summary does not project shared reservation rows or pending shared counts.
  const statusSummaryNoProjection =
    await client.get<Record<string, unknown>>("/api/status");
  assert(!("reservations" in statusSummaryNoProjection));
  assert(
    (statusSummaryNoProjection.runners as Array<Record<string, unknown>>).every(
      (entry) => !("pendingSharedResources" in entry),
    ),
  );

  // Repeated reconciliation and release are idempotent and tolerate missing rows.
  const beforeReconcile = (await detail(guarded.id)).events;
  for (let index = 0; index < 3; index++) {
    await client.get(`/api/status`);
    await client.get(`/api/reservations?state=all&runId=${guarded.id}`);
    await client.get(`/api/reservations?state=all&runId=${contender.id}`);
  }
  const afterReconcile = (await detail(guarded.id)).events;
  assert.equal(
    afterReconcile.filter((event) => event.type === "resource.expired").length,
    beforeReconcile.filter((event) => event.type === "resource.expired").length,
  );
  assert.equal(
    afterReconcile.filter((event) => event.type === "resource.reconciled")
      .length,
    beforeReconcile.filter((event) => event.type === "resource.reconciled")
      .length,
  );
  assert.equal(
    (await detail(releaseRun.id)).events.filter(
      (event) => event.type === "resource.released",
    ).length,
    1,
  );
  const repeatedStatus = await rawStatus(
    releaseRun.id,
    "release-runner",
    "cancelled",
  );
  assert(repeatedStatus.status === 404 || repeatedStatus.status === 409);
  assert.equal(
    (await detail(releaseRun.id)).events.filter(
      (event) => event.type === "resource.released",
    ).length,
    1,
  );

  const recentList = await client.get<ReservationView[]>("/api/reservations");
  assert(recentList.some((row) => row.state === "expired"));
  assert(recentList.some((row) => row.state === "released"));
  assert(
    recentList.some(
      (row) =>
        row.state === "active" ||
        row.state === "expired" ||
        row.state === "released",
    ),
  );
}
