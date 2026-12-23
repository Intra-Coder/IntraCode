import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RunnerOffer } from "@software-factory/core";
import {
  claimOffer,
  type ClaimOfferView,
  cli,
  client,
  confirmOffer,
  create,
  detail,
  extraRunners,
  heartbeatSnapshot,
  markerInvocations,
  models,
  psql,
  rawStatus,
  refreshRunner,
  reservations,
  root,
  runtimeIn,
  setStatus,
  sqlLiteral,
  stopFixtureRunner,
  status,
  url,
  wait,
} from "./pilot-harness";

const rawConfirm = (offerId: string, runnerId: string) =>
  fetch(`${url}/api/offers/${offerId}/confirm`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ runnerId }),
  });

async function verifyOfferSharedResourceExpiry(): Promise<void> {
  // Stop background Runners polling claim so this scenario exercises the
  // confirmation revalidation itself instead of ambient reconciliation.
  for (const extra of extraRunners) {
    try {
      extra.kill("SIGKILL");
    } catch {
      // Already exited.
    }
  }
  await wait(async () =>
    extraRunners.every(
      (extra) => extra.exitCode !== null || extra.signalCode !== null,
    ),
  );
  const offerRunnerARoot = join(root, "runtime-offer-runner-a");
  const offerRunnerBRoot = join(root, "runtime-offer-runner-b");
  // Shared-resource reservations are revalidated atomically on confirmation:
  // a reservation TTL shorter than the offer lease cannot start the Run.
  await client.post("/api/projects", {
    id: "fixture-offer-shared",
    name: "fixture-offer-shared",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["offer-profile"],
      maxConcurrentRuns: 2,
      sharedResourceTtlMs: 1000,
    },
  });
  const offerSharedKey = "project:fixture-offer-shared/exclusive:1";
  const offerSharedRun = await create("offer-shared-expiry", "explore", 1, {
    projectId: "fixture-offer-shared",
    sharedResources: [offerSharedKey],
    prompt: "offer-shared-secret",
  });
  const offerSharedClaim = await claimOffer("offer-runner-a");
  assert.equal(offerSharedClaim?.run.id, offerSharedRun.id);
  assert.equal(offerSharedClaim?.offer.state, "offered");
  assert.equal(
    (await reservations(`state=active&runId=${offerSharedRun.id}`)).length,
    1,
  );
  const offerSharedMarkerBefore = markerInvocations();
  await Bun.sleep(1150);
  const offerSharedConfirm = await rawConfirm(
    offerSharedClaim!.offer.id,
    "offer-runner-a",
  );
  assert.equal(offerSharedConfirm.status, 409);
  const offerSharedConfirmBody = (await offerSharedConfirm.json()) as {
    error?: string;
    status?: string;
  };
  assert.equal(offerSharedConfirmBody.status, "shared-resource");
  assert(offerSharedConfirmBody.error?.includes("reservation"));
  assert.equal(markerInvocations(), offerSharedMarkerBefore);
  const offerSharedDetail = await detail(offerSharedRun.id);
  assert.equal(offerSharedDetail.run.status, "blocked");
  assert.equal(offerSharedDetail.run.result?.reason, "reservation-expired");
  assert(
    !offerSharedDetail.events.some((event) => event.type === "offer.confirmed"),
  );
  assert(
    !offerSharedDetail.events.some(
      (event) => event.type === "capacity.activated",
    ),
  );
  assert(
    !offerSharedDetail.events.some((event) => event.type === "run.running"),
  );
  assert(
    offerSharedDetail.events.some(
      (event) =>
        event.type === "resource.reconciled" &&
        event.data.reason === "reservation-expired",
    ),
  );
  assert.equal(
    (await reservations(`state=all&runId=${offerSharedRun.id}`))[0]?.state,
    "expired",
  );
  assert(
    (offerSharedDetail.capacityReservations ?? []).every(
      (reservation) => reservation.state === "released",
    ),
  );
  assert(
    (offerSharedDetail.offers ?? []).every(
      (offer) => offer.state === "released",
    ),
  );
  assert(!existsSync(join(offerRunnerARoot, "runs", offerSharedRun.id)));
  assert(!existsSync(join(offerRunnerBRoot, "runs", offerSharedRun.id)));
  assert(
    !JSON.stringify(offerSharedDetail.events).includes("offer-shared-secret"),
  );

  // A missing shared-resource reservation between claim and confirmation is
  // also rejected atomically without confirming the offer or starting runtime.
  const offerMissingKey = "project:fixture-offer-shared/exclusive:2";
  const offerMissingRun = await create("offer-shared-missing", "explore", 1, {
    projectId: "fixture-offer-shared",
    sharedResources: [offerMissingKey],
  });
  const offerMissingClaim = await claimOffer("offer-runner-b");
  assert.equal(offerMissingClaim?.run.id, offerMissingRun.id);
  psql(
    `DELETE FROM shared_resource_reservations WHERE run_id = ${sqlLiteral(offerMissingRun.id)}`,
  );
  const offerMissingConfirm = await rawConfirm(
    offerMissingClaim!.offer.id,
    "offer-runner-b",
  );
  assert.equal(offerMissingConfirm.status, 409);
  const offerMissingConfirmBody = (await offerMissingConfirm.json()) as {
    error?: string;
    status?: string;
  };
  assert.equal(offerMissingConfirmBody.status, "shared-resource");
  assert(offerMissingConfirmBody.error?.includes("missing"));
  const offerMissingDetail = await detail(offerMissingRun.id);
  assert.equal(offerMissingDetail.run.status, "blocked");
  assert.equal(offerMissingDetail.run.result?.reason, "reservation-missing");
  assert(
    !offerMissingDetail.events.some(
      (event) => event.type === "offer.confirmed",
    ),
  );
  assert(
    !offerMissingDetail.events.some(
      (event) => event.type === "capacity.activated",
    ),
  );
  assert(
    offerMissingDetail.events.some(
      (event) =>
        event.type === "resource.reconciled" &&
        event.data.reason === "reservation-missing",
    ),
  );
  assert(
    (offerMissingDetail.capacityReservations ?? []).every(
      (reservation) => reservation.state === "released",
    ),
  );
  assert(
    (offerMissingDetail.offers ?? []).every(
      (offer) => offer.state === "released",
    ),
  );
  assert(!existsSync(join(offerRunnerBRoot, "runs", offerMissingRun.id)));
}

export async function verifyOffers() {
  await stopFixtureRunner();
  // Offers: unconfirmed Offers expire without runtime/process, release the
  // pending capacity reservation, and confirmation starts the Run.
  const registerOfferRunner = async (
    id: string,
    host: string,
    profile: string,
    margins: Record<string, number> = {},
  ) => {
    const workspaceRoot = join(root, `runtime-${id}`);
    await client.post("/api/runners", {
      id,
      name: `Offer ${id}`,
      kind: "temporary",
      profile,
      host,
      workspaceRoot,
      capabilities: { tasks: ["explore"] },
      measurementLimits: [],
      margins,
    });
    await client.post("/api/runners/heartbeat", {
      ...heartbeatSnapshot(id, host),
      name: `Offer ${id}`,
      kind: "temporary",
      workspaceRoot,
      reconciled: true,
      measuredAt: new Date().toISOString(),
    });
    return workspaceRoot;
  };
  await client.post("/api/projects", {
    id: "fixture-offer",
    name: "fixture-offer",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["offer-profile"],
      maxConcurrentRuns: 2,
    },
  });
  const offerRunnerARoot = await registerOfferRunner(
    "offer-runner-a",
    "offer-host-a",
    "offer-profile",
  );
  const offerRunnerBRoot = await registerOfferRunner(
    "offer-runner-b",
    "offer-host-b",
    "offer-profile",
  );
  const offerExpiryRun = await create("offer-expiry", "explore", 1, {
    projectId: "fixture-offer",
    prompt: "offer-secret-prompt-value",
  });
  const offerMarkerBefore = markerInvocations();
  const offered = await claimOffer("offer-runner-a");
  assert(offered);
  assert.equal(offered.run.id, offerExpiryRun.id);
  assert.equal(offered.run.status, "assigned");
  assert.equal(offered.run.assignedRunner, "offer-runner-a");
  assert.equal(offered.offer.runId, offerExpiryRun.id);
  assert.equal(offered.offer.runnerId, "offer-runner-a");
  assert.equal(offered.offer.state, "offered");
  assert.equal(offered.offer.leaseMs, 8000);
  const offeredLeaseMs =
    Date.parse(offered.offer.expiresAt) - Date.parse(offered.offer.offeredAt);
  assert(offeredLeaseMs >= 7800 && offeredLeaseMs <= 8100);
  const pendingOfferCaps = await client.get<
    Array<{ state: string; runnerId: string }>
  >(`/api/capacity-reservations?state=pending&runId=${offerExpiryRun.id}`);
  assert.equal(pendingOfferCaps.length, 1);
  assert.equal(pendingOfferCaps[0]?.state, "pending");
  assert.equal(pendingOfferCaps[0]?.runnerId, "offer-runner-a");
  assert.equal(
    (
      await client.get<unknown[]>(
        `/api/capacity-reservations?state=active&runId=${offerExpiryRun.id}`,
      )
    ).length,
    0,
  );
  assert(!existsSync(join(offerRunnerARoot, "runs", offerExpiryRun.id)));
  assert(
    !existsSync(runtimeIn(join(root, "runtime-multi-a"), offerExpiryRun.id)),
  );
  assert(
    !existsSync(runtimeIn(join(root, "runtime-multi-b"), offerExpiryRun.id)),
  );
  assert.equal(markerInvocations(), offerMarkerBefore);

  const offeredApi = await client.get<RunnerOffer[]>(
    `/api/offers?state=offered&runId=${offerExpiryRun.id}`,
  );
  assert.equal(offeredApi.length, 1);
  assert.equal(offeredApi[0]?.id, offered.offer.id);
  const offeredCliJson = JSON.parse(
    cli("offers", "--state", "offered", "--run", offerExpiryRun.id, "--json"),
  ) as RunnerOffer[];
  assert.equal(offeredCliJson.length, 1);
  assert.equal(offeredCliJson[0]?.id, offered.offer.id);
  const offeredCliText = cli(
    "offers",
    "--state",
    "offered",
    "--run",
    offerExpiryRun.id,
  );
  assert(offeredCliText.includes(offered.offer.id));
  assert(offeredCliText.includes("offered"));
  assert(offeredCliText.includes("offer-runner-a"));
  const offeredShow = cli("run", "show", offerExpiryRun.id);
  assert(offeredShow.includes("Ofertas"));
  assert(offeredShow.includes(offered.offer.id));
  assert(offeredShow.includes("offered"));
  const statusWithOffers = await client.get<{ offers?: RunnerOffer[] }>(
    "/api/status",
  );
  assert(
    statusWithOffers.offers?.some((offer) => offer.id === offered.offer.id),
  );
  assert.equal((await fetch(`${url}/api/offers?state=bogus`)).status, 400);

  // The status endpoint cannot mark an unconfirmed offer as running.
  const prematureRunning = await rawStatus(
    offerExpiryRun.id,
    "offer-runner-a",
    "running",
  );
  assert.notEqual(prematureRunning.status, 200);
  assert.equal((await detail(offerExpiryRun.id)).run.status, "assigned");

  // Execution progress events on an unconfirmed assigned Run cannot advance
  // progress or persist the event.
  const unconfirmedEvent = await fetch(
    `${url}/api/runs/${offerExpiryRun.id}/events`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId: "offer-runner-a",
        type: "model.failed",
        data: { model: "fixture/model#low", reason: "unconfirmed-event" },
      }),
    },
  );
  assert.equal(unconfirmedEvent.status, 409);
  const unconfirmedEventDetail = await detail(offerExpiryRun.id);
  assert.equal(unconfirmedEventDetail.run.status, "assigned");
  assert.equal(unconfirmedEventDetail.run.progressSeq ?? 0, 0);
  assert(
    !unconfirmedEventDetail.events.some(
      (event) => event.data.reason === "unconfirmed-event",
    ),
  );

  await Bun.sleep(8100);
  await refreshRunner("offer-runner-a");
  // Periodic reconciliation is off in the pilot; reading reservations runs it.
  await client.get("/api/reservations");
  await status(offerExpiryRun.id, "queued");
  const expiredOfferDetail = await detail(offerExpiryRun.id);
  assert.equal(expiredOfferDetail.run.status, "queued");
  assert.equal(expiredOfferDetail.run.assignedRunner, null);
  assert.equal(expiredOfferDetail.run.startedAt, null);
  const expiredOffers = await client.get<RunnerOffer[]>(
    `/api/offers?state=all&runId=${offerExpiryRun.id}`,
  );
  assert.equal(expiredOffers.length, 1);
  assert.equal(expiredOffers[0]?.state, "expired");
  assert(expiredOffers[0]?.expiredAt);
  assert.equal(expiredOffers[0]?.confirmedAt, null);
  const expiredCaps = await client.get<
    Array<{ state: string; releasedAt: string | null }>
  >(`/api/capacity-reservations?state=all&runId=${offerExpiryRun.id}`);
  assert.equal(expiredCaps.length, 1);
  assert.equal(expiredCaps[0]?.state, "released");
  assert(expiredCaps[0]?.releasedAt);
  const expiredEvents = expiredOfferDetail.events;
  assert(expiredEvents.some((event) => event.type === "offer.created"));
  assert(expiredEvents.some((event) => event.type === "offer.expired"));
  assert(expiredEvents.some((event) => event.type === "capacity.reserved"));
  assert(
    expiredEvents.some(
      (event) =>
        event.type === "capacity.released" &&
        event.data.reason === "offer-expired",
    ),
  );
  assert(
    expiredEvents.some(
      (event) =>
        event.type === "run.requeued" && event.data.reason === "offer-expired",
    ),
  );
  assert(!expiredEvents.some((event) => event.type === "offer.confirmed"));
  assert(!JSON.stringify(expiredEvents).includes("offer-secret-prompt-value"));
  assert(!existsSync(join(offerRunnerARoot, "runs", offerExpiryRun.id)));
  assert.equal(markerInvocations(), offerMarkerBefore);
  const expiredOfferConfirm = await rawConfirm(
    offered.offer.id,
    "offer-runner-a",
  );
  assert.equal(expiredOfferConfirm.status, 409);
  assert((await expiredOfferConfirm.text()).includes("expired"));
  assert.equal((await detail(offerExpiryRun.id)).run.status, "queued");

  const reoffered = await claimOffer("offer-runner-b");
  assert(reoffered);
  assert.equal(reoffered.run.id, offerExpiryRun.id);
  assert.notEqual(reoffered.offer.id, offered.offer.id);
  assert.equal(reoffered.offer.runnerId, "offer-runner-b");
  assert.equal(reoffered.offer.state, "offered");
  const wrongRunnerConfirm = await rawConfirm(
    reoffered.offer.id,
    "offer-runner-a",
  );
  assert.equal(wrongRunnerConfirm.status, 409);
  assert((await wrongRunnerConfirm.text()).includes("runner"));
  assert.equal((await detail(offerExpiryRun.id)).run.status, "assigned");
  const confirmedOffer = await confirmOffer(
    "offer-runner-b",
    reoffered.offer.id,
  );
  assert.equal(confirmedOffer.run.status, "running");
  assert(confirmedOffer.run.startedAt);
  assert.equal(confirmedOffer.offer.state, "confirmed");
  assert(confirmedOffer.offer.confirmedAt);
  assert.equal(confirmedOffer.capacityReservation?.state, "active");
  assert(!existsSync(join(offerRunnerBRoot, "runs", offerExpiryRun.id)));
  assert.equal(markerInvocations(), offerMarkerBefore);
  const confirmedOfferDetail = await detail(offerExpiryRun.id);
  assert(
    confirmedOfferDetail.events.some(
      (event) => event.type === "offer.confirmed",
    ),
  );
  assert(
    confirmedOfferDetail.events.some(
      (event) => event.type === "capacity.activated",
    ),
  );
  assert(
    confirmedOfferDetail.events.some((event) => event.type === "run.running"),
  );
  assert.equal(confirmedOfferDetail.offers?.length, 2);
  const confirmedOffersApi = await client.get<RunnerOffer[]>(
    `/api/offers?state=confirmed&runId=${offerExpiryRun.id}`,
  );
  assert.equal(confirmedOffersApi.length, 1);
  assert.equal(confirmedOffersApi[0]?.id, reoffered.offer.id);
  const confirmedOffersCli = JSON.parse(
    cli("offers", "--state", "confirmed", "--run", offerExpiryRun.id, "--json"),
  ) as RunnerOffer[];
  assert.equal(confirmedOffersCli.length, 1);
  assert.equal(confirmedOffersCli[0]?.id, reoffered.offer.id);
  const confirmedShow = cli("run", "show", offerExpiryRun.id);
  assert(confirmedShow.includes("Ofertas"));
  assert(confirmedShow.includes(reoffered.offer.id));
  assert(confirmedShow.includes("confirmed"));
  assert.equal(
    (
      await client.get<Array<{ state: string }>>(
        `/api/capacity-reservations?state=active&runId=${offerExpiryRun.id}`,
      )
    ).length,
    1,
  );
  assert.equal(
    (
      await client.get<unknown[]>(
        `/api/capacity-reservations?state=pending&runId=${offerExpiryRun.id}`,
      )
    ).length,
    0,
  );
  // Execution progress events require the assigned Runner identity.
  const missingRunnerEvent = await fetch(
    `${url}/api/runs/${offerExpiryRun.id}/events`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "model.failed",
        data: { model: "fixture/model#low", reason: "missing-runner-event" },
      }),
    },
  );
  assert.equal(missingRunnerEvent.status, 400);
  const wrongRunnerEvent = await fetch(
    `${url}/api/runs/${offerExpiryRun.id}/events`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId: "offer-runner-a",
        type: "model.failed",
        data: { model: "fixture/model#low", reason: "wrong-runner-event" },
      }),
    },
  );
  assert.equal(wrongRunnerEvent.status, 409);
  const rejectedEventsDetail = await detail(offerExpiryRun.id);
  assert.equal(rejectedEventsDetail.run.progressSeq ?? 0, 0);
  assert(
    !rejectedEventsDetail.events.some(
      (event) =>
        event.data.reason === "missing-runner-event" ||
        event.data.reason === "wrong-runner-event",
    ),
  );
  await setStatus(offerExpiryRun.id, "offer-runner-b", "cancelled");
  await status(offerExpiryRun.id, "cancelled");

  await verifyOfferSharedResourceExpiry();

  // Simultaneous claims and confirmations competing for the last capacity
  // never exceed the Orchestrator's limit.
  await client.post("/api/projects", {
    id: "fixture-offer-race",
    name: "fixture-offer-race",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["offer-race-profile"],
      maxConcurrentRuns: 1,
    },
  });
  await registerOfferRunner(
    "offer-race-a",
    "offer-race-host-a",
    "offer-race-profile",
  );
  await registerOfferRunner(
    "offer-race-b",
    "offer-race-host-b",
    "offer-race-profile",
  );
  const raceOfferRunA = await create("offer-race-1", "explore", 1, {
    projectId: "fixture-offer-race",
    prompt: "race-secret",
  });
  const raceOfferRunB = await create("offer-race-2", "explore", 1, {
    projectId: "fixture-offer-race",
  });
  await refreshRunner("offer-race-a");
  await refreshRunner("offer-race-b");
  const raceOfferResults = await Promise.all([
    client.post<ClaimOfferView | null>("/api/runs/claim", {
      runnerId: "offer-race-a",
    }),
    client.post<ClaimOfferView | null>("/api/runs/claim", {
      runnerId: "offer-race-b",
    }),
  ]);
  const raceOfferWinners = raceOfferResults.filter(
    (result): result is ClaimOfferView => result !== null,
  );
  assert.equal(raceOfferWinners.length, 1);
  const raceOffer = raceOfferWinners[0]!;
  assert.equal(raceOffer.run.id, raceOfferRunA.id);
  assert.equal(raceOffer.offer.runnerId, raceOffer.run.assignedRunner);
  const racePendingCaps = await client.get<
    Array<{ state: string; projectId: string; runId: string }>
  >(`/api/capacity-reservations?state=pending&runId=${raceOfferRunA.id}`);
  assert.equal(racePendingCaps.length, 1);
  assert.equal(racePendingCaps[0]?.state, "pending");
  assert.equal(racePendingCaps[0]?.projectId, "fixture-offer-race");
  assert.equal(
    (
      await client.get<unknown[]>(
        `/api/capacity-reservations?state=active&runId=${raceOfferRunA.id}`,
      )
    ).length,
    0,
  );
  assert.equal((await detail(raceOfferRunA.id)).run.status, "assigned");
  assert.equal((await detail(raceOfferRunB.id)).run.status, "queued");
  assert.equal(
    (
      await client.get<RunnerOffer[]>(
        `/api/offers?state=all&runId=${raceOfferRunB.id}`,
      )
    ).length,
    0,
  );
  const otherRaceRunner =
    raceOffer.offer.runnerId === "offer-race-a"
      ? "offer-race-b"
      : "offer-race-a";
  await refreshRunner(otherRaceRunner);
  const [raceConfirmA, raceConfirmB, raceClaimDuringConfirm] =
    await Promise.all([
      rawConfirm(raceOffer.offer.id, raceOffer.offer.runnerId),
      rawConfirm(raceOffer.offer.id, raceOffer.offer.runnerId),
      client.post<ClaimOfferView | null>("/api/runs/claim", {
        runnerId: otherRaceRunner,
      }),
    ]);
  assert.deepEqual([raceConfirmA.status, raceConfirmB.status], [200, 200]);
  assert.equal(raceClaimDuringConfirm, null);
  assert.equal((await detail(raceOfferRunB.id)).run.status, "queued");
  const raceConfirmedDetail = await detail(raceOfferRunA.id);
  assert.equal(raceConfirmedDetail.run.status, "running");
  assert.equal(
    raceConfirmedDetail.events.filter(
      (event) => event.type === "offer.confirmed",
    ).length,
    1,
  );
  assert.equal(
    raceConfirmedDetail.events.filter(
      (event) => event.type === "capacity.activated",
    ).length,
    1,
  );
  assert.equal(
    raceConfirmedDetail.events.filter((event) => event.type === "offer.created")
      .length,
    1,
  );
  assert.equal(
    (
      await client.get<Array<{ state: string }>>(
        `/api/capacity-reservations?state=active&runId=${raceOfferRunA.id}`,
      )
    ).length,
    1,
  );
  assert.equal(
    (
      await client.get<unknown[]>(
        `/api/capacity-reservations?state=pending&runId=${raceOfferRunA.id}`,
      )
    ).length,
    0,
  );
  await refreshRunner("offer-race-a");
  await refreshRunner("offer-race-b");
  const whileFullClaims = await Promise.all([
    client.post<ClaimOfferView | null>("/api/runs/claim", {
      runnerId: "offer-race-a",
    }),
    client.post<ClaimOfferView | null>("/api/runs/claim", {
      runnerId: "offer-race-b",
    }),
  ]);
  assert(whileFullClaims.every((result) => result === null));
  assert.equal((await detail(raceOfferRunB.id)).run.status, "queued");
  const raceProjectCapacity = (
    await client.get<Array<{ state: string; projectId: string }>>(
      "/api/capacity-reservations?state=all",
    )
  ).filter(
    (reservation) =>
      reservation.projectId === "fixture-offer-race" &&
      (reservation.state === "pending" || reservation.state === "active"),
  );
  assert.equal(raceProjectCapacity.length, 1);
  await setStatus(raceOfferRunA.id, raceOffer.offer.runnerId, "cancelled");
  await status(raceOfferRunA.id, "cancelled");
  const raceSecondOffer = await claimOffer("offer-race-b");
  assert(raceSecondOffer);
  assert.equal(raceSecondOffer.run.id, raceOfferRunB.id);
  const raceSecondConfirm = await confirmOffer(
    "offer-race-b",
    raceSecondOffer.offer.id,
  );
  assert.equal(raceSecondConfirm.run.status, "running");
  await setStatus(raceOfferRunB.id, "offer-race-b", "cancelled");
  await status(raceOfferRunB.id, "cancelled");

  // Runner concurrency is also enforced when claims race for one slot.
  for (const projectId of [
    "fixture-offer-single-a",
    "fixture-offer-single-b",
  ]) {
    await client.post("/api/projects", {
      id: projectId,
      name: projectId,
      repoPath: join(root, "repo"),
      gitRemote: "local",
      policy: {
        autonomy: 0,
        allowedModels: models.map((model) => model + "#low"),
        allowedRunnerProfiles: ["offer-single-profile"],
        maxConcurrentRuns: 4,
      },
    });
  }
  await registerOfferRunner(
    "offer-single",
    "offer-single-host",
    "offer-single-profile",
    { maxConcurrentRuns: 1 },
  );
}
