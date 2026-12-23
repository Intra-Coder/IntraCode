import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  claim,
  client,
  create,
  db,
  detail,
  models,
  pilotPgArgs,
  processes,
  registerRunner,
  reservations,
  root,
  runtime,
  type RunView,
  setStatus,
  start,
  status,
  wait,
} from "./pilot-harness";

const manifestOf = (runId: string) =>
  JSON.parse(readFileSync(join(runtime(runId), "ownership.json"), "utf8")) as {
    phase: string;
    synced?: boolean;
    outcome?: { status: string };
  };

/** Preparing the worktree of a large project takes longer than the TTL. */
export async function verifySlowPreparation() {
  const prepareKey = "project:fixture-ttl/prepare:1";
  const slowCheckout = join(root, "repo", ".git", "hooks", "post-checkout");
  writeFileSync(slowCheckout, "#!/bin/sh\nsleep 6\n", { mode: 0o755 });
  const slowRun = await create("AFTER-EXPIRY-SLOW", "explore", 1, {
    sharedResources: [prepareKey],
    projectId: "fixture-ttl",
  });
  await status(slowRun.id, "succeeded");
  rmSync(slowCheckout);
  assert(
    (await detail(slowRun.id)).events.some(
      (event) =>
        event.type === "resource.renewed" && event.data.key === prepareKey,
    ),
  );
}

export async function verifyReservationExpiry() {
  // Stop the real Runner so the synthetic host/shared-resource claims below are
  // driven deterministically over HTTP; it restarts before the TTL fixture.
  processes.runner!.kill("SIGKILL");
  await wait(async () => processes.runner?.signalCode === "SIGKILL");

  // Host identity is validated against the assigned Runner; unknown hosts block safely.
  const mismatchKey = "host:other-host/port:7777";
  const mismatchRun = await create("host-mismatch", "explore", 1, {
    sharedResources: [mismatchKey],
  });
  await registerRunner("mismatch-runner", "fixture-host");
  const mismatchClaim = await claim("mismatch-runner");
  assert.equal(mismatchClaim, null);
  await status(mismatchRun.id, "blocked");
  const mismatchDetail = await detail(mismatchRun.id);
  assert(mismatchDetail.run.error?.includes("other-host/port:7777"));
  assert.equal(mismatchDetail.run.result?.reason, "shared-resource-scope");
  assert.equal(
    (await reservations(`state=all&runId=${mismatchRun.id}`)).length,
    0,
  );
  await client.post("/api/projects", {
    id: "fixture-host-unknown",
    name: "fixture-host-unknown",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["default"],
    },
  });
  const unknownHostKey = "host:ghost-host/port:8888";
  const unknownHostRun = await create("host-unknown", "explore", 1, {
    sharedResources: [unknownHostKey],
    projectId: "fixture-host-unknown",
  });
  await registerRunner("ghost-runner", "ghost-host");
  execFileSync("psql", [
    ...pilotPgArgs,
    db,
    "-c",
    "UPDATE runners SET host = '' WHERE id = 'ghost-runner'",
  ]);
  const unknownHostClaim = await client.post<RunView | null>(
    "/api/runs/claim",
    { runnerId: "ghost-runner" },
  );
  assert.equal(unknownHostClaim, null);
  await status(unknownHostRun.id, "blocked");
  const unknownHostDetail = await detail(unknownHostRun.id);
  assert(unknownHostDetail.run.error?.includes("runner host unavailable"));
  assert.equal(
    (await reservations(`state=all&runId=${unknownHostRun.id}`)).length,
    0,
  );

  // Two hosts can reserve the same port separately; same host/port conflicts.
  const hostPortA = "host:host-a/port:5432";
  const hostPortB = "host:host-b/port:5432";
  const hostARun = await create("host-a-port", "explore", 1, {
    sharedResources: [hostPortA],
  });
  const hostBRun = await create("host-b-port", "explore", 1, {
    sharedResources: [hostPortB],
  });
  await registerRunner("host-a-runner", "host-a");
  await registerRunner("host-b-runner", "host-b");
  const hostAClaim = await claim("host-a-runner");
  const hostBClaim = await claim("host-b-runner");
  assert.equal(hostAClaim?.id, hostARun.id);
  assert.equal(hostBClaim?.id, hostBRun.id);
  const hostRows = await reservations("state=active");
  assert(
    hostRows.some(
      (row) => row.resourceKey === hostPortA && row.runId === hostARun.id,
    ),
  );
  assert(
    hostRows.some(
      (row) => row.resourceKey === hostPortB && row.runId === hostBRun.id,
    ),
  );
  const sameHostRun = await create("host-a-conflict", "explore", 1, {
    sharedResources: [hostPortA],
  });
  await registerRunner("host-a-runner-2", "host-a");
  const sameHostClaim = await claim("host-a-runner-2");
  assert.equal(sameHostClaim, null);
  await status(sameHostRun.id, "blocked");
  assert((await detail(sameHostRun.id)).run.error?.includes(hostARun.id));
  await setStatus(hostARun.id, "host-a-runner", "cancelled");
  await status(hostARun.id, "cancelled");
  await setStatus(hostBRun.id, "host-b-runner", "cancelled");
  await status(hostBRun.id, "cancelled");

  processes.runner = start("runner", { FACTORY_OPENCODE_TIMEOUT_MS: "15000" });

  // TTL + reconciliation: crashed active process without progress loses the reservation
  // and dirty work is preserved for recovery.
  const ttlExpireKey = "project:fixture-ttl/expire:1";
  const stalled = await create("STALL-NOPROGRESS", "explore", 1, {
    sharedResources: [ttlExpireKey],
    projectId: "fixture-ttl",
    prompt: "ttl-secret-prompt-value",
  });
  await wait(
    async () =>
      existsSync(join(runtime(stalled.id), "worktree", "stalled-dirty.txt")) &&
      existsSync(join(runtime(stalled.id), "tmp", "1.jsonl")),
  );
  processes.runner!.kill("SIGKILL");
  await wait(async () => processes.runner?.signalCode === "SIGKILL");
  await wait(async () => {
    await reservations(`state=all&runId=${stalled.id}`);
    return (await detail(stalled.id)).run.status === "blocked";
  });
  const stalledDetail = await detail(stalled.id);
  assert(stalledDetail.run.error?.includes(ttlExpireKey));
  assert(stalledDetail.run.error?.includes("reconcil"));
  assert.equal(stalledDetail.run.result?.reason, "reservation-expired");
  const stalledEvents = stalledDetail.events;
  assert(stalledEvents.some((event) => event.type === "resource.expired"));
  assert(stalledEvents.some((event) => event.type === "resource.reconciled"));
  assert(stalledEvents.some((event) => event.type === "run.blocked"));
  assert(!JSON.stringify(stalledEvents).includes("ttl-secret-prompt-value"));
  const stalledReservation = (
    await reservations(`state=all&runId=${stalled.id}`)
  ).find((reservation) => reservation.resourceKey === ttlExpireKey);
  assert.equal(stalledReservation?.state, "expired");
  assert(existsSync(join(runtime(stalled.id), "worktree")));
  assert.equal(
    readFileSync(
      join(runtime(stalled.id), "worktree", "stalled-dirty.txt"),
      "utf8",
    ),
    "dirty\n",
  );
  processes.runner = start("runner");
  const afterExpiry = await create("AFTER-EXPIRY", "explore", 1, {
    sharedResources: [ttlExpireKey],
    projectId: "fixture-ttl",
  });
  await status(afterExpiry.id, "succeeded");
  assert(existsSync(join(runtime(stalled.id), "worktree")));
  await wait(async () => manifestOf(stalled.id).synced === true);
  assert.equal(manifestOf(stalled.id).outcome?.status, "failed");
  assert.notEqual(manifestOf(stalled.id).phase, "cleaned");
  const afterExpiryEvents = (await detail(afterExpiry.id)).events;
  assert(
    afterExpiryEvents.some(
      (event) =>
        event.type === "resource.acquired" && event.data.key === ttlExpireKey,
    ),
  );
  assert(
    afterExpiryEvents.some(
      (event) =>
        event.type === "resource.released" && event.data.key === ttlExpireKey,
    ),
  );

  await verifySlowPreparation();

  // Progress output from the Harness renews the reservation and the Run succeeds.
  const renewKey = "project:fixture-ttl/renew:1";
  const progressRun = await create("PROGRESS-RENEW", "explore", 1, {
    sharedResources: [renewKey],
    projectId: "fixture-ttl",
    prompt: "progress-secret-prompt-value",
  });
  await status(progressRun.id, "succeeded");
  const progressDetail = await detail(progressRun.id);
  const renewedEvents = progressDetail.events.filter(
    (event) => event.type === "resource.renewed",
  );
  assert(renewedEvents.length >= 1);
  for (const event of renewedEvents) {
    assert.equal(event.data.key, renewKey);
    assert.equal(event.data.runId, progressRun.id);
    assert.equal(event.data.runnerId, "fixture");
    assert(
      ["harness-output", "harness-step", "run-event"].includes(
        event.data.reason as string,
      ),
    );
    assert.equal(typeof event.data.version, "number");
    assert(event.data.expiresAt);
  }
  assert(renewedEvents.some((event) => event.data.reason === "harness-output"));
  assert(
    !JSON.stringify(progressDetail.events).includes(
      "progress-secret-prompt-value",
    ),
  );
  const progressReservation = (
    await reservations(`state=all&runId=${progressRun.id}`)
  ).find((reservation) => reservation.resourceKey === renewKey);
  assert(progressReservation);
  assert.equal(progressReservation.state, "released");
  assert(progressReservation.version > 1);
  assert(
    Date.parse(renewedEvents[0]!.data.expiresAt as string) >
      Date.parse(progressReservation.acquiredAt) + 3800,
  );

  // Parsed Harness tool/step lines renew through the harness-step source.
  const stepKey = "project:fixture-ttl/step:1";
  const stepRun = await create("STEP-RENEW", "explore", 1, {
    sharedResources: [stepKey],
    projectId: "fixture-ttl",
  });
  await status(stepRun.id, "succeeded");
  const stepRenewed = (await detail(stepRun.id)).events.filter(
    (event) =>
      event.type === "resource.renewed" && event.data.reason === "harness-step",
  );
  assert(stepRenewed.length >= 1);
  assert(
    stepRenewed.every(
      (event) => event.data.key === stepKey && event.data.runId === stepRun.id,
    ),
  );
  assert(
    stepRenewed.some(
      (event) =>
        typeof event.data.version === "number" &&
        event.data.version > 1 &&
        typeof event.data.expiresAt === "string",
    ),
  );

  // Silent Harness: the Runner authority watchdog stops the process group at TTL
  // expiry; Orchestrator reconciliation blocks the owner preserving dirty work,
  // and a new Run can acquire the key.
  const silentKey = "project:fixture-ttl/silent:1";
  const silentRun = await create("SILENT-WRITE", "explore", 1, {
    sharedResources: [silentKey],
    projectId: "fixture-ttl",
  });
  const silentWorktree = join(runtime(silentRun.id), "worktree");
  await wait(async () => existsSync(join(silentWorktree, "silent-writes.log")));
  const silentPid = Number(
    readFileSync(join(silentWorktree, "silent.pid"), "utf8").trim(),
  );
  assert(Number.isSafeInteger(silentPid) && silentPid > 1);
  await wait(async () => {
    try {
      process.kill(silentPid, 0);
      return false;
    } catch {
      return true;
    }
  });
  const stoppedSize = readFileSync(
    join(silentWorktree, "silent-writes.log"),
  ).length;
  await Bun.sleep(250);
  assert.equal(
    readFileSync(join(silentWorktree, "silent-writes.log")).length,
    stoppedSize,
  );
  await wait(async () => {
    await reservations(`state=all&runId=${silentRun.id}`);
    const status = (await detail(silentRun.id)).run.status;
    return status === "blocked" || status === "failed";
  });
  const silentDetail = await detail(silentRun.id);
  assert(["blocked", "failed"].includes(silentDetail.run.status));
  assert(existsSync(silentWorktree));
  assert.equal(
    readFileSync(join(silentWorktree, "silent-dirty.txt"), "utf8"),
    "dirty\n",
  );
  await wait(async () => manifestOf(silentRun.id).synced === true);
  assert.notEqual(manifestOf(silentRun.id).outcome?.status, "succeeded");
  assert.notEqual(manifestOf(silentRun.id).phase, "cleaned");
  const silentReplacement = await create("AFTER-EXPIRY", "explore", 1, {
    sharedResources: [silentKey],
    projectId: "fixture-ttl",
  });
  await status(silentReplacement.id, "succeeded");
  assert(existsSync(silentWorktree));

  // Stop the real Runner so claims can be driven deterministically over HTTP.
  processes.runner.kill();
  await wait(
    async () =>
      processes.runner?.exitCode !== null ||
      processes.runner?.signalCode !== null,
  );
  const guardReservationKey = "project:fixture-ttl/guard:1";

  // Concurrent claims for the same key admit exactly one Run.
  const raceKey = "project:fixture/race:1";
  const raceA = await create("race-a", "explore", 1, {
    sharedResources: [raceKey],
  });
  const raceB = await create("race-b", "explore", 1, {
    sharedResources: [raceKey],
  });
  const raceEntrants = await Promise.all([
    claim("race-runner-a").then((result) => ({
      runnerId: "race-runner-a",
      claim: result,
    })),
    claim("race-runner-b").then((result) => ({
      runnerId: "race-runner-b",
      claim: result,
    })),
  ]);
  const raceWinners = raceEntrants.filter((entry) => entry.claim !== null);
  const raceLosers = raceEntrants.filter((entry) => entry.claim === null);
  assert.equal(raceWinners.length, 1);
  const raceWinner = raceWinners[0]!;
  const raceLoser = raceLosers[0]!;
  const raceWinnerRun = raceWinner.claim!.id === raceA.id ? raceA : raceB;
  const raceLoserRun = raceWinnerRun.id === raceA.id ? raceB : raceA;
  assert.equal(raceWinner.claim!.id, raceWinnerRun.id);
  for (let attempt = 0; attempt < 4; attempt++) {
    if ((await detail(raceLoserRun.id)).run.status !== "queued") break;
    await claim(raceLoser.runnerId);
  }
  await status(raceLoserRun.id, "blocked");
  const raceLoserDetail = await detail(raceLoserRun.id);
  assert(raceLoserDetail.run.error?.includes(raceKey));
  assert(raceLoserDetail.run.error?.includes(raceWinnerRun.id));
  assert(!existsSync(runtime(raceLoserRun.id)));
  const raceActive = (await reservations("state=active")).filter(
    (reservation) => reservation.resourceKey === raceKey,
  );
  assert.equal(raceActive.length, 1);
  assert.equal(raceActive[0]!.runId, raceWinnerRun.id);
  assert.equal(
    raceActive[0]!.runnerId,
    raceWinner.claim!.assignedRunner ?? raceWinner.runnerId,
  );
  await setStatus(
    raceWinnerRun.id,
    raceWinner.claim!.assignedRunner ?? raceWinner.runnerId,
    "cancelled",
  );
  await status(raceWinnerRun.id, "cancelled");

  // Distinct keys are admitted in parallel.
  const parallelKeyA = "project:fixture/parallel-a:1";
  const parallelKeyB = "project:fixture/parallel-b:1";
  const parallelA = await create("parallel-a", "explore", 1, {
    sharedResources: [parallelKeyA],
  });
  const parallelB = await create("parallel-b", "explore", 1, {
    sharedResources: [parallelKeyB],
  });
  const parallelRunners = ["parallel-runner-a", "parallel-runner-b"];
  let parallelClaims: Array<RunView | null> = await Promise.all(
    parallelRunners.map((runnerId) => claim(runnerId)),
  );
  // Deterministic selection may hand the first Run to only one Runner; the
  // other Runner receives the next Run on a subsequent poll.
  for (
    let attempt = 0;
    attempt < 4 && parallelClaims.some((c) => !c);
    attempt++
  ) {
    parallelClaims = await Promise.all(
      parallelRunners.map((runnerId, index) =>
        parallelClaims[index] ? parallelClaims[index] : claim(runnerId),
      ),
    );
  }
  const parallelAdmitted = parallelRunners.map((runnerId, index) => ({
    runnerId,
    claim: parallelClaims[index],
  }));
  assert(parallelAdmitted.every((entry) => entry.claim !== null));
  assert.deepEqual(
    parallelAdmitted.map((entry) => entry.claim!.id).sort(),
    [parallelA.id, parallelB.id].sort(),
  );
  const activeParallel = (await reservations("state=active")).filter(
    (reservation) =>
      reservation.resourceKey === parallelKeyA ||
      reservation.resourceKey === parallelKeyB,
  );
  assert.equal(activeParallel.length, 2);
  for (const entry of parallelAdmitted) {
    await setStatus(
      entry.claim!.id,
      entry.claim!.assignedRunner ?? entry.runnerId,
      "cancelled",
    );
    await status(entry.claim!.id, "cancelled");
  }

  // Two projects use distinct keys and are admitted in parallel.
  const projectParallelA = await create("project-parallel-a", "explore", 1, {
    sharedResources: ["project:fixture/parallel-proj:1"],
  });
  const projectParallelB = await create("project-parallel-b", "explore", 1, {
    sharedResources: ["project:fixture-ttl/parallel-proj:1"],
    projectId: "fixture-ttl",
  });
  let projectClaims = await Promise.all(
    ["project-parallel-runner-a", "project-parallel-runner-b"].map(
      async (runnerId) => ({ runnerId, claim: await claim(runnerId) }),
    ),
  );
  for (
    let attempt = 0;
    attempt < 4 && projectClaims.some((entry) => !entry.claim);
    attempt++
  ) {
    projectClaims = await Promise.all(
      projectClaims.map(async (entry) =>
        entry.claim
          ? entry
          : { runnerId: entry.runnerId, claim: await claim(entry.runnerId) },
      ),
    );
  }
  assert(projectClaims.every((entry) => entry.claim !== null));
  assert.deepEqual(
    projectClaims.map((entry) => entry.claim!.id).sort(),
    [projectParallelA.id, projectParallelB.id].sort(),
  );
  const projectParallelRows = (await reservations("state=active")).filter(
    (row) =>
      row.resourceKey === "project:fixture/parallel-proj:1" ||
      row.resourceKey === "project:fixture-ttl/parallel-proj:1",
  );
  assert.equal(projectParallelRows.length, 2);
  for (const entry of projectClaims) {
    await setStatus(
      entry.claim!.id,
      entry.claim!.assignedRunner ?? entry.runnerId,
      "cancelled",
    );
    await status(entry.claim!.id, "cancelled");
  }

  // A partial conflict acquires nothing.
  const atomicHeldKey = "project:fixture/atomic-held:1";
  const atomicFreeKey = "project:fixture/atomic-free:1";
  const atomicHolder = await create("atomic-holder", "explore", 1, {
    sharedResources: [atomicHeldKey],
  });
  const atomicHolderClaim = await claim("atomic-holder-runner");
  assert.equal(atomicHolderClaim?.id, atomicHolder.id);
  const partialRun = await create("atomic-partial", "explore", 1, {
    sharedResources: [atomicFreeKey, atomicHeldKey],
  });
  const partialClaim = await claim("atomic-partial-runner");
  assert.equal(partialClaim, null);
  await status(partialRun.id, "blocked");
  const partialDetail = await detail(partialRun.id);
  assert(partialDetail.run.error?.includes(atomicHeldKey));
  assert(partialDetail.run.error?.includes(atomicHolder.id));
  assert(
    !partialDetail.events.some((event) => event.type === "resource.acquired"),
  );
  const allAfterPartial = await reservations("state=all");
  assert(
    !allAfterPartial.some(
      (reservation) => reservation.resourceKey === atomicFreeKey,
    ),
  );
  assert(
    allAfterPartial.some(
      (reservation) =>
        reservation.resourceKey === atomicHeldKey &&
        reservation.runId === atomicHolder.id &&
        reservation.state === "active",
    ),
  );
  await setStatus(atomicHolder.id, "atomic-holder-runner", "cancelled");
  await status(atomicHolder.id, "cancelled");
  assert(
    !(await reservations("state=all")).some(
      (reservation) => reservation.resourceKey === atomicFreeKey,
    ),
  );

  return { guardReservationKey };
}

export type ReservationExpiryFacts = Awaited<
  ReturnType<typeof verifyReservationExpiry>
>;
